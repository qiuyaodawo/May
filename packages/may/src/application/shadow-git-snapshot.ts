import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { canonicalizePath } from "../internal/canonical-path.js";
import { hasErrorCode } from "../storage/index.js";
import { requireGitSuccess, runShadowGit } from "./shadow-git-commands.js";

/** @experimental */
export interface ShadowGitSnapshotOptions {
  readonly workspace: string;
  readonly storageDirectory: string;
  readonly maxUntrackedFileBytes?: number;
}

/** @experimental */
export interface StagedShadowGitRevert {
  readonly targetTree: string;
  readonly originalTree: string;
  readonly paths: readonly string[];
}

/** @experimental */
export interface ShadowGitSnapshotStore {
  capture(): Promise<string>;
  diff(fromTree: string, toTree?: string): Promise<string>;
  stageRevert(targetTree: string, paths?: readonly string[]): Promise<StagedShadowGitRevert>;
  clearRevert(staged: StagedShadowGitRevert): Promise<void>;
  commitRevert(staged: StagedShadowGitRevert): Promise<void>;
}

interface TreeEntry {
  readonly mode: string;
  readonly oid: string;
}

const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const sensitivePath =
  /^(?:\.git(?:[. ]*|~\d+)|git~\d+|\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.docker|\.env(?:rc|\..*)?|\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials|\.gitconfig|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|(?:.*[-_.])?(?:credentials|secrets)(?:[_.-].*)?|.*\.(?:pem|key|pfx|p12|keystore|kdbx))$/iu;

/** @experimental */
export async function openShadowGitSnapshotStore(options: ShadowGitSnapshotOptions): Promise<ShadowGitSnapshotStore> {
  const workspace = await realpath(resolve(options.workspace));
  if (!(await lstat(workspace)).isDirectory()) throw new Error("Shadow Git workspace must be a directory");
  const storage = await canonicalizePath(resolve(options.storageDirectory));
  const maxUntracked = options.maxUntrackedFileBytes ?? 2 * 1024 * 1024;
  if (!Number.isSafeInteger(maxUntracked) || maxUntracked < 0) {
    throw new RangeError("maxUntrackedFileBytes must be a nonnegative safe integer");
  }
  const probe = await runShadowGit(workspace, ["rev-parse", "--show-toplevel"]);
  const repo = probe.code === 0 ? await realpath(probe.output.toString().trimEnd()) : undefined;
  if (repo === undefined && !probe.stderr.includes("not a git repository"))
    requireGitSuccess(probe, "repository discovery");
  if (within(workspace, storage) || (repo !== undefined && within(repo, storage))) {
    throw new Error("Shadow Git storage must be outside the workspace and its source Git repository");
  }
  await mkdir(storage, { recursive: true, mode: 0o700 });
  const identity = process.platform === "win32" ? workspace.toLowerCase() : workspace;
  const directory = join(storage, `shadow-${createHash("sha256").update(identity).digest("hex")}`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new Error("Shadow Git storage must be a directory");
  const gitDir = join(directory, "git");
  await initializeRepository(workspace, directory, gitDir);
  const store = new SnapshotStore(workspace, directory, gitDir, repo !== undefined, maxUntracked);
  await store.cleanStaleIndexes();
  return store;
}

class SnapshotStore implements ShadowGitSnapshotStore {
  private activeRevert: StagedShadowGitRevert | undefined;
  private revertQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly workspace: string,
    private readonly directory: string,
    private readonly gitDir: string,
    private readonly hasSourceRepo: boolean,
    private readonly maxUntracked: number,
  ) {}

  async cleanStaleIndexes(): Promise<void> {
    for (const name of await readdir(this.directory)) {
      const match = /^index-(\d+)-[a-f0-9-]+(?:\.lock)?$/u.exec(name);
      if (match === null || processIsAlive(Number(match[1]))) continue;
      await rm(join(this.directory, name), { force: true });
    }
  }

  async capture(): Promise<string> {
    const publishedIndex = join(this.directory, "index");
    const index = join(this.directory, `index-${process.pid}-${randomUUID()}`);
    try {
      try {
        await copyFile(publishedIndex, index, constants.COPYFILE_EXCL);
      } catch (error) {
        if (!hasErrorCode(error, "ENOENT")) throw error;
      }
      await this.git(["read-tree", "--empty"], { index });
      const files = new Map<string, boolean>();
      const paths = (bytes: Buffer) => bytes.toString("utf8").split("\0").filter(Boolean);
      if (this.hasSourceRepo) {
        const tracked = await runShadowGit(this.workspace, ["ls-files", "--cached", "-z"]);
        for (const path of paths(requireGitSuccess(tracked, "list tracked files"))) files.set(path, true);
      }
      const untracked = ["ls-files", "--others", "--exclude-standard", "-z"];
      const listed = this.hasSourceRepo
        ? requireGitSuccess(await runShadowGit(this.workspace, untracked), "list untracked files")
        : await this.git(untracked, { index });
      for (const path of paths(listed)) {
        if (!files.has(path)) files.set(path, false);
      }
      const entries: string[] = [];
      for (const [path, tracked] of files) {
        if (!isSafeRelativePath(path)) continue;
        const file = await this.readFile(path, tracked ? undefined : this.maxUntracked);
        if (file === undefined) continue;
        const sha = (await this.git(["hash-object", "-w", "--no-filters", "--stdin"], { input: file.data }))
          .toString()
          .trim();
        entries.push(`${file.mode} ${sha}\t${path}\0`);
      }
      if (entries.length > 0)
        await this.git(["update-index", "-z", "--index-info"], { index, input: entries.join("") });
      const tree = (await this.git(["write-tree"], { index })).toString().trim();
      await renameWithSharingRetry(index, publishedIndex);
      return tree;
    } finally {
      await rm(index, { force: true });
      await rm(`${index}.lock`, { force: true });
    }
  }

  async diff(fromTree: string, toTree?: string): Promise<string> {
    const from = validateOid(fromTree);
    const to = toTree === undefined ? await this.capture() : validateOid(toTree);
    return (
      await this.git([
        "diff-tree",
        "--no-commit-id",
        "--no-ext-diff",
        "--no-textconv",
        "--binary",
        "-r",
        "-p",
        from,
        to,
      ])
    ).toString();
  }

  stageRevert(targetTree: string, paths?: readonly string[]): Promise<StagedShadowGitRevert> {
    return this.enqueue(async () => {
      if (this.activeRevert !== undefined) throw new Error("Resolve the active shadow Git revert first");
      const target = await this.entries(targetTree);
      const originalTree = await this.capture();
      const original = await this.entries(originalTree);
      const wanted = paths === undefined ? undefined : paths.map(validateRelativePath);
      const changed = [...new Set([...original.keys(), ...target.keys()])]
        .sort()
        .filter(
          (path) =>
            (wanted === undefined || wanted.some((value) => path === value || path.startsWith(`${value}/`))) &&
            !sameEntry(original.get(path), target.get(path)),
        );
      await this.apply(changed, original, target);
      this.activeRevert = Object.freeze({ targetTree, originalTree, paths: Object.freeze(changed) });
      return this.activeRevert;
    });
  }

  clearRevert(staged: StagedShadowGitRevert): Promise<void> {
    return this.enqueue(async () => {
      this.assertActive(staged);
      await this.apply(staged.paths, await this.entries(staged.targetTree), await this.entries(staged.originalTree));
      this.activeRevert = undefined;
    });
  }

  commitRevert(staged: StagedShadowGitRevert): Promise<void> {
    return this.enqueue(async () => {
      this.assertActive(staged);
      this.activeRevert = undefined;
    });
  }

  private assertActive(staged: StagedShadowGitRevert): void {
    if (this.activeRevert !== staged) throw new Error("Shadow Git revert is not active in this store");
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.revertQueue.then(operation);
    this.revertQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async apply(
    paths: readonly string[],
    before: ReadonlyMap<string, TreeEntry>,
    after: ReadonlyMap<string, TreeEntry>,
  ): Promise<void> {
    const completed: string[] = [];
    try {
      // Delete files before creating new files under the same directory names.
      const ordered = [...paths.filter((path) => !after.has(path)), ...paths.filter((path) => after.has(path))];
      for (const path of ordered) {
        await this.restore(path, before.get(path), after.get(path));
        completed.push(path);
      }
    } catch (error) {
      const failures: unknown[] = [error];
      for (const path of completed.reverse()) {
        try {
          await this.restore(path, after.get(path), before.get(path));
        } catch (rollbackError) {
          failures.push(rollbackError);
        }
      }
      if (failures.length > 1) throw new AggregateError(failures, "Shadow Git revert and recovery failed");
      throw error;
    }
  }

  private async restore(path: string, current: TreeEntry | undefined, target: TreeEntry | undefined): Promise<void> {
    const absolute = await this.workspacePath(path);
    const existing = await this.readFile(path);
    if (
      current === undefined
        ? existing !== undefined
        : existing === undefined || existing.mode !== current.mode || !existing.data.equals(await this.blob(current))
    ) {
      throw new Error(`Workspace file changed after shadow capture: ${path}`);
    }
    if (target === undefined) {
      await unlink(absolute);
      return;
    }
    const data = await this.blob(target);
    if (existing === undefined) {
      try {
        if (!(await lstat(absolute)).isDirectory())
          throw new Error(`Workspace file changed after shadow capture: ${path}`);
        await removeEmptyDirectories(absolute);
      } catch (error) {
        if (!hasErrorCode(error, "ENOENT")) throw error;
      }
    }
    await mkdir(dirname(absolute), { recursive: true });
    await this.workspacePath(path);
    const temporary = join(dirname(absolute), `.may-shadow-${randomUUID()}`);
    try {
      await writeFile(temporary, data, { flag: "wx", mode: target.mode === "100755" ? 0o755 : 0o644 });
      await renameWithSharingRetry(temporary, absolute);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  private blob(entry: TreeEntry): Promise<Buffer> {
    return this.git(["cat-file", "blob", entry.oid]);
  }

  private async entries(tree: string): Promise<ReadonlyMap<string, TreeEntry>> {
    const output = await this.git([
      "ls-tree",
      "-r",
      "-z",
      "--format=%(objectmode)%x09%(objectname)%x09%(path)",
      validateOid(tree),
    ]);
    const entries = new Map<string, TreeEntry>();
    for (const line of output.toString("utf8").split("\0").filter(Boolean)) {
      const first = line.indexOf("\t");
      const second = line.indexOf("\t", first + 1);
      const mode = line.slice(0, first);
      if (mode !== "100644" && mode !== "100755") throw new Error("Unsupported file mode in shadow Git tree");
      entries.set(validateRelativePath(line.slice(second + 1)), {
        mode,
        oid: validateOid(line.slice(first + 1, second)),
      });
    }
    return entries;
  }

  private async readFile(
    path: string,
    maxBytes?: number,
  ): Promise<{ readonly data: Buffer; readonly mode: string } | undefined> {
    try {
      const absolute = await this.workspacePath(path);
      const before = await lstat(absolute);
      if (!before.isFile() || (maxBytes !== undefined && before.size > maxBytes)) return undefined;
      const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const after = await handle.stat();
        if (!after.isFile() || before.ino !== after.ino || before.dev !== after.dev) {
          throw new Error(`Workspace file changed while reading: ${path}`);
        }
        const data = maxBytes === undefined ? await handle.readFile() : await readBounded(handle, maxBytes);
        return data === undefined ? undefined : { data, mode: (after.mode & 0o100) === 0 ? "100644" : "100755" };
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (hasErrorCode(error, "ENOENT") || hasErrorCode(error, "ENOTDIR")) return undefined;
      throw error;
    }
  }

  private async workspacePath(path: string): Promise<string> {
    validateRelativePath(path);
    const absolute = join(this.workspace, path);
    const expected = dirname(absolute);
    const parent = await canonicalizePath(expected);
    if (relative(parent, expected) !== "") throw new Error(`Shadow Git path uses an aliased directory: ${path}`);
    return absolute;
  }

  private async git(
    args: readonly string[],
    options: { readonly index?: string; readonly input?: Buffer | string } = {},
  ): Promise<Buffer> {
    return requireGitSuccess(
      await runShadowGit(this.workspace, args, { ...options, gitDir: this.gitDir }),
      args[0] ?? "command",
    );
  }
}

async function readBounded(handle: Awaited<ReturnType<typeof open>>, bytes: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let total = 0;
  while (total <= bytes) {
    const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, bytes - total + 1));
    const result = await handle.read(buffer, 0, buffer.length, null);
    if (result.bytesRead === 0) return Buffer.concat(chunks, total);
    chunks.push(buffer.subarray(0, result.bytesRead));
    total += result.bytesRead;
  }
  return undefined;
}

async function removeEmptyDirectories(directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  if (entries.some((entry) => !entry.isDirectory())) throw new Error(`Workspace directory is not empty: ${directory}`);
  for (const entry of entries) await removeEmptyDirectories(join(directory, entry.name));
  await rmdir(directory);
}

async function initializeRepository(workspace: string, directory: string, gitDir: string): Promise<void> {
  try {
    if (!(await lstat(gitDir)).isDirectory()) throw new Error("Invalid shadow Git directory");
    return;
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) throw error;
  }
  const temporary = join(directory, `init-${randomUUID()}`);
  try {
    requireGitSuccess(await runShadowGit(workspace, ["init", "--bare", "--template=", temporary]), "initialize");
    try {
      await rename(temporary, gitDir);
    } catch (error) {
      if (!(await lstat(gitDir)).isDirectory()) throw error;
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function renameWithSharingRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (
        process.platform !== "win32" ||
        attempt >= 6 ||
        !["EPERM", "EACCES", "EBUSY"].some((code) => hasErrorCode(error, code))
      )
        throw error;
      await delay(2 ** attempt);
    }
  }
}

function isSafeRelativePath(path: string): boolean {
  return (
    !isAbsolute(path) &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    path
      .split("/")
      .every(
        (part) =>
          part !== "" &&
          part !== "." &&
          part !== ".." &&
          !sensitivePath.test(part) &&
          (process.platform !== "win32" ||
            !/[:<>|"*?]|[. ]$|^(?:con|aux|nul|prn|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part)),
      )
  );
}

function validateRelativePath(path: string): string {
  if (!isSafeRelativePath(path) || basename(path) === "") throw new TypeError(`Unsafe shadow Git path: ${path}`);
  return path;
}

function validateOid(oid: string): string {
  if (!oidPattern.test(oid)) throw new TypeError("Invalid shadow Git tree hash");
  return oid;
}

function within(root: string, path: string): boolean {
  const child = relative(root, path);
  return child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

function sameEntry(left: TreeEntry | undefined, right: TreeEntry | undefined): boolean {
  return left?.mode === right?.mode && left?.oid === right?.oid;
}

function processIsAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (hasErrorCode(error, "ESRCH")) return false;
    if (hasErrorCode(error, "EPERM")) return true;
    throw error;
  }
}

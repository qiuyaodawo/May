import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { hasErrorCode } from "@sortedyuan/may/storage";
import type { TaskWorkspace } from "./task-workspace.js";
import { resourceId, ResourceJournal } from "./resource-journal.js";

const exec = promisify(execFile);

interface WorktreeState {
  readonly format: 1;
  readonly revision: number;
  readonly source: string;
  readonly base: string;
}

/** @experimental */
export interface WorktreeTaskWorkspaceOptions {
  readonly sourceDirectory: string;
  readonly directory: string;
  readonly base?: string;
  readonly maxOutputBytes?: number;
}

/** @experimental */
export interface WorktreeTaskPatch {
  readonly taskId: string;
  readonly base: string;
  readonly branch: string;
  readonly commit: string;
  readonly patch: string;
}

/** @experimental */
export type WorktreeMergePreview =
  | { readonly status: "clean"; readonly tree: string; readonly branch: string }
  | { readonly status: "conflict"; readonly details: string; readonly rescueBranch: string };

function inside(root: string, target: string): boolean {
  const delta = relative(root, target);
  return delta === "" || (delta !== ".." && !delta.startsWith(`..${sep}`) && !isAbsolute(delta));
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function oid(value: string): string {
  const id = value.trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(id)) throw new Error("Expected a Git object id");
  return id;
}

async function git(directory: string, args: readonly string[], maxBuffer: number) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)));
  return exec("git", ["-c", "core.hooksPath=", "-c", "commit.gpgSign=false", ...args], {
    cwd: directory,
    env: { ...env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_EDITOR: "true" },
    maxBuffer,
    windowsHide: true,
  });
}

/** Git worktree isolation for task files. Source integration is a host operation. @experimental */
export class WorktreeTaskWorkspaceManager {
  private readonly namespace: string;
  private readonly operations = new Map<string, Promise<unknown>>();
  private closing?: Promise<void>;

  private constructor(
    readonly sourceDirectory: string,
    readonly directory: string,
    readonly base: string,
    private readonly maximum: number,
    private readonly journal: ResourceJournal<WorktreeState>,
  ) {
    this.namespace = digest(directory).slice(0, 16);
  }

  static async open(options: WorktreeTaskWorkspaceOptions): Promise<WorktreeTaskWorkspaceManager> {
    const maximum = options.maxOutputBytes ?? 4 * 1024 * 1024;
    if (!Number.isSafeInteger(maximum) || maximum < 1) throw new RangeError("maxOutputBytes must be positive");
    const rootResult = await git(options.sourceDirectory, ["rev-parse", "--show-toplevel"], maximum);
    const source = await realpath(rootResult.stdout.trim());
    const intended = resolve(options.directory);
    if (inside(source, intended) || inside(intended, source)) throw new Error("Worktree state overlaps source");
    await mkdir(intended, { recursive: true });
    const directory = await realpath(intended);
    if (inside(source, directory) || inside(directory, source) || (await lstat(intended)).isSymbolicLink()) {
      throw new Error("Worktree state overlaps source or uses a symbolic link");
    }
    const candidate = await resolveCommit(source, options.base ?? "HEAD", maximum);
    const journal = await ResourceJournal.open<WorktreeState>(
      join(directory, "worktrees.jsonl"),
      { format: 1, revision: 0, source, base: candidate },
      (state) => {
        if (
          state.format !== 1 ||
          !Number.isSafeInteger(state.revision) ||
          state.revision < 0 ||
          state.source !== source ||
          typeof state.base !== "string" ||
          oid(state.base) !== state.base ||
          (options.base !== undefined && state.base !== candidate)
        ) {
          throw new Error("Worktree repository or base changed");
        }
      },
      65_536,
    );
    try {
      const { base } = await journal.snapshot();
      await resolveCommit(source, base, maximum);
      return new WorktreeTaskWorkspaceManager(source, directory, base, maximum, journal);
    } catch (error) {
      await journal.close();
      throw error;
    }
  }

  async prepare(taskId: string): Promise<TaskWorkspace> {
    const { directory, branch } = this.task(taskId);
    return this.serialize(taskId, async () => {
      const info = await lstat(directory).catch((error: unknown) => {
        if (hasErrorCode(error, "ENOENT")) return undefined;
        throw error;
      });
      if (info === undefined) {
        const exists = await git(
          this.sourceDirectory,
          ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
          this.maximum,
        ).then(
          () => true,
          (error: unknown) => {
            if (!exitedWith(error, 1)) throw error;
            return false;
          },
        );
        if (exists) {
          await git(this.sourceDirectory, ["worktree", "add", "--", directory, branch], this.maximum);
        } else {
          await git(
            this.sourceDirectory,
            ["worktree", "add", "--no-track", "-b", branch, "--", directory, this.base],
            this.maximum,
          );
        }
      }
      await this.verify(directory, branch);
      return { taskId, directory };
    });
  }

  /** Capture staged and unstaged tracked changes plus unignored files, preserving the task branch. */
  async collect(taskId: string): Promise<WorktreeTaskPatch> {
    const { directory, branch } = this.task(taskId);
    return this.serialize(taskId, async () => {
      const previous = await this.verify(directory, branch);
      await git(directory, ["add", "-A", "--", "."], this.maximum);
      const tree = oid((await git(directory, ["write-tree"], this.maximum)).stdout);
      const { stdout } = await git(
        directory,
        ["diff", "--binary", "--no-color", "--no-ext-diff", "--no-textconv", this.base, tree, "--"],
        this.maximum,
      );
      const oldTree = oid((await git(directory, ["rev-parse", `${previous}^{tree}`], this.maximum)).stdout);
      let commit = previous;
      if (tree !== oldTree) {
        const result = await git(
          directory,
          [
            "-c",
            "user.name=May",
            "-c",
            "user.email=may-worktree@localhost",
            "commit-tree",
            tree,
            "-p",
            previous,
            "-m",
            "Capture task workspace",
          ],
          this.maximum,
        );
        commit = oid(result.stdout);
        await git(directory, ["update-ref", `refs/heads/${branch}`, commit, previous], this.maximum);
      }
      return { taskId, base: this.base, branch, commit, patch: stdout };
    });
  }

  /** Preview integration against a commit, retaining the task branch when Git reports a conflict. */
  async previewMerge(taskId: string, target = "HEAD"): Promise<WorktreeMergePreview> {
    const { directory, branch } = this.task(taskId);
    return this.serialize(taskId, async () => {
      const commit = await this.verify(directory, branch);
      const targetCommit = await resolveCommit(this.sourceDirectory, target, this.maximum);
      try {
        const { stdout } = await git(
          this.sourceDirectory,
          ["merge-tree", "--write-tree", targetCommit, commit],
          this.maximum,
        );
        return { status: "clean", tree: oid(stdout), branch };
      } catch (error) {
        if (!exitedWith(error, 1) || !("stdout" in error) || typeof error.stdout !== "string") throw error;
        return { status: "conflict", details: error.stdout, rescueBranch: branch };
      }
    });
  }

  /** Remove only a clean checkout. The branch remains available for review and rescue. */
  async remove(taskId: string): Promise<void> {
    const { directory, branch } = this.task(taskId);
    await this.serialize(taskId, async () => {
      await this.verify(directory, branch);
      await git(this.sourceDirectory, ["worktree", "remove", "--", directory], this.maximum);
    });
  }

  close(): Promise<void> {
    this.closing ??= Promise.allSettled([...this.operations.values()]).then(() => this.journal.close());
    return this.closing;
  }

  private task(taskId: string) {
    resourceId(taskId, "workspace task id");
    const key = digest(taskId);
    return { directory: join(this.directory, key), branch: `may-task/${this.namespace}/${key}` };
  }

  private async verify(directory: string, branch: string): Promise<string> {
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink() || relative(await realpath(directory), directory) !== "") {
      throw new Error("Task worktree directory changed identity");
    }
    const { stdout } = await git(
      directory,
      ["rev-parse", "--show-toplevel", "--path-format=absolute", "--git-common-dir"],
      this.maximum,
    );
    const [top, common] = stdout.trim().split(/\r?\n/u);
    const source = (
      await git(this.sourceDirectory, ["rev-parse", "--path-format=absolute", "--git-common-dir"], this.maximum)
    ).stdout.trim();
    if (
      top === undefined ||
      common === undefined ||
      relative(directory, top) !== "" ||
      relative(source, common) !== ""
    ) {
      throw new Error("Task worktree repository changed identity");
    }
    const ref = (await git(directory, ["symbolic-ref", "HEAD"], this.maximum)).stdout.trim();
    if (ref !== `refs/heads/${branch}`) throw new Error("Task worktree branch changed identity");
    return oid((await git(directory, ["rev-parse", "HEAD"], this.maximum)).stdout);
  }

  private async serialize<T>(taskId: string, work: () => Promise<T>): Promise<T> {
    if (this.closing !== undefined) throw new Error("Task workspace manager is closed");
    const result = (this.operations.get(taskId) ?? Promise.resolve()).then(work, work);
    this.operations.set(taskId, result);
    try {
      return await result;
    } finally {
      if (this.operations.get(taskId) === result) this.operations.delete(taskId);
    }
  }
}

async function resolveCommit(directory: string, revision: string, maximum: number): Promise<string> {
  return oid(
    (await git(directory, ["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`], maximum)).stdout,
  );
}

function exitedWith(error: unknown, code: number): error is Error {
  return error instanceof Error && "code" in error && error.code === code;
}

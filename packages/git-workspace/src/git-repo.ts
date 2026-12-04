import { createHash } from "node:crypto";
import { access, lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { simpleGit, type SimpleGit, type StatusResult } from "simple-git";
import { hasErrorCode } from "@sortedyuan/may/storage";
import { sanitizedGitEnv } from "./git-environment.js";

export interface GitRepositoryFiles {
  readonly repository: string;
  readonly reader: SimpleGit;
  resolveCommit(value: string): Promise<string>;
  relativeFile(value: string): string;
  excluded(path: string): boolean;
  assertFileParents(path: string): Promise<void>;
}

export function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

export async function repositoryIdentity(
  git: SimpleGit,
  workspace: string,
): Promise<{ repository: string; commonDirectory: string }> {
  const [repository, common, extra] = (await git.revparse(["--show-toplevel", "--git-common-dir"])).trim().split("\n");
  if (!repository || !common || extra !== undefined) throw new Error("Git returned an invalid repository identity");
  return { repository: await realpath(repository), commonDirectory: await realpath(resolve(workspace, common)) };
}

export function literalPath(value: string): string {
  return `:(literal)${value}`;
}

export async function resolveCommit(reader: SimpleGit, value: string): Promise<string> {
  if (value.startsWith("-") || value.includes("\0") || value.includes("\n")) throw new Error("Git version is invalid");
  return (await reader.revparse(["--verify", `${value}^{commit}`])).trim();
}

export async function readHead(reader: SimpleGit, status: StatusResult): Promise<string | undefined> {
  if (status.current?.startsWith("No commits yet on ") || status.current?.startsWith("Initial commit on "))
    return undefined;
  try {
    return await resolveCommit(reader, "HEAD");
  } catch (error) {
    if ((await reader.raw(["rev-parse", "--is-inside-work-tree"])) !== "true") throw error;
    const branches = await reader.branchLocal();
    if (branches.all.length === 0 && !status.detached) return undefined;
    throw error;
  }
}

export function createGit(options: Parameters<typeof simpleGit>[0]): SimpleGit {
  const allowEnvironment =
    typeof options === "object" && options !== null && "allowEnvironment" in options
      ? options.allowEnvironment
      : undefined;
  return simpleGit(options).env(sanitizedGitEnv(allowEnvironment));
}

export function isGitMetadataPath(path: string): boolean {
  return path.split(/[\\/]/u).some((segment) => {
    const lower = segment.toLowerCase();
    if (lower === ".git") return true;
    if (process.platform === "win32") {
      if (/^\.git[. ]+$/u.test(lower)) return true;
      if (/^git~[0-9]+$/u.test(lower)) return true;
    }
    return false;
  });
}

function pathKey(value: string): string {
  const resolved = resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function samePath(left: string, right: string): boolean {
  return pathKey(left) === pathKey(right);
}

export function isWithin(root: string, path: string): boolean {
  const value = relative(pathKey(root), pathKey(path));
  return value === "" || (!value.startsWith(`..${sep}`) && value !== ".." && !isAbsolute(value));
}

export async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return false;
    throw error;
  }
}

export function fingerprint(content: Buffer, mode: string): string {
  return createHash("sha256").update(mode).update(content).digest("hex");
}

export async function regularFile(path: string): Promise<{ content: Buffer; mode: string } | undefined> {
  let stat;
  try {
    stat = await lstat(path);
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return undefined;
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("File restoration supports regular files only");
  return { content: await readFile(path), mode: (stat.mode & 0o111) === 0 ? "100644" : "100755" };
}

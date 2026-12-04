import { spawn } from "node:child_process";
import { hasErrorCode } from "@sortedyuan/may/storage";
import { sanitizedGitEnv } from "./git-environment.js";

export interface GitResult {
  readonly code: number | null;
  readonly output: Buffer;
  readonly stderr: string;
}

export async function runShadowGit(
  cwd: string,
  args: readonly string[],
  options: { readonly gitDir?: string; readonly index?: string; readonly input?: string | Buffer } = {},
): Promise<GitResult> {
  const child = spawn("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
    cwd,
    env: {
      ...sanitizedGitEnv(),
      LC_ALL: "C",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_LITERAL_PATHSPECS: "1",
      ...(options.gitDir === undefined ? {} : { GIT_DIR: options.gitDir, GIT_WORK_TREE: cwd }),
      ...(options.index === undefined ? {} : { GIT_INDEX_FILE: options.index }),
    },
    windowsHide: true,
  });
  return new Promise((resolve, reject) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (value: Buffer) => stdout.push(value));
    child.stderr.on("data", (value: Buffer) => stderr.push(value));
    child.once("error", reject);
    child.stdin.once("error", (error: unknown) => {
      if (!hasErrorCode(error, "EPIPE")) reject(error);
    });
    child.once("close", (code) =>
      resolve({ code, output: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() }),
    );
    child.stdin.end(options.input);
  });
}

export function requireGitSuccess(result: GitResult, action: string): Buffer {
  if (result.code !== 0) throw new Error(`Shadow Git ${action} failed: ${result.stderr.trim() || result.code}`);
  return result.output;
}

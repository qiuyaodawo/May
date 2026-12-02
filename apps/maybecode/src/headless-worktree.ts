import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { MaybeCodeUsageError } from "./errors.js";

const git = promisify(execFile);

function sanitizedGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^GIT_/iu.test(key)) env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

export async function createHeadlessWorktree(
  workspace: string,
  name: string | true,
  signal: AbortSignal,
): Promise<string> {
  if (name !== true && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u.test(name)) {
    throw new MaybeCodeUsageError("Worktree name must contain 1–64 letters, digits, underscores or hyphens");
  }
  const env = sanitizedGitEnv();
  const { stdout } = await git("git", ["rev-parse", "--show-toplevel"], { cwd: workspace, env, signal });
  const root = resolve(stdout.trim());
  const path = join(dirname(root), `${basename(root)}-${name === true ? randomUUID() : name}`);
  await git("git", ["-c", "core.hooksPath=", "worktree", "add", "--detach", "--", path, "HEAD"], {
    cwd: root,
    env,
    signal,
  });
  return resolve(path, relative(root, workspace));
}

import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { CodingToolError } from "./errors.js";

export async function applyWithGit(
  root: string,
  patch: string,
  flags: readonly string[],
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)));
  const child = spawn("git", ["-c", "core.quotePath=true", "-c", "apply.whitespace=nowarn", "apply", ...flags, "-"], {
    cwd: root,
    env: {
      ...env,
      GIT_CEILING_DIRECTORIES: dirname(root),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    },
    windowsHide: true,
    signal,
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let size = 0;
  let error: unknown;
  const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
    size += chunk.length;
    if (size <= 2 * 1024 * 1024) chunks.push(chunk);
    else if (error === undefined) {
      error = new RangeError("Git patch output exceeded its byte limit");
      child.kill();
    }
  };
  child.stdout.on("data", collect(stdout));
  child.stderr.on("data", collect(stderr));
  child.stdin.on("error", (failure) => {
    error ??= failure;
  });
  child.on("error", (failure) => {
    error ??= failure;
  });
  const status = new Promise<number | null>((resolve) => child.once("close", resolve));
  child.stdin.end(patch, "utf8");
  const code = await status;
  signal.throwIfAborted();
  if (code !== 0 || error !== undefined) {
    throw new CodingToolError(
      "CODING_TOOL_PATCH_INVALID",
      `apply_patch: ${Buffer.concat(stderr).toString("utf8").slice(0, 2000).trim() || "Git could not process the patch"}`,
      { cause: error },
    );
  }
  return new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(stdout));
}

export function patchPaths(output: string): string[] {
  const entries = output.split("\u0000");
  if (entries.pop() !== "") throw new Error("Unterminated Git path output");
  const paths = entries.map((entry) => {
    const path = /^\d+\t\d+\t([^\u0000]+)$/u.exec(entry)?.[1];
    if (
      path === undefined ||
      /[:\\\r\n\t]/u.test(path) ||
      path.split("/").some((part) => part === "" || part === "." || part === ".." || part.toLowerCase() === ".git")
    ) {
      throw new CodingToolError(
        "CODING_TOOL_PATCH_INVALID",
        "apply_patch: expected safe paths and regular UTF-8 file changes",
      );
    }
    return path;
  });
  if (paths.length === 0 || paths.length > 100 || new Set(paths).size !== paths.length) {
    throw new CodingToolError("CODING_TOOL_PATCH_INVALID", "apply_patch: expected 1–100 unique paths");
  }
  return paths;
}

import { open, opendir, stat } from "node:fs/promises";
import { basename, dirname, extname } from "node:path";
import { CodingToolError } from "./errors.js";
import { resolveExistingWorkspacePath, resolveWritableWorkspacePath } from "./workspace-path.js";

export async function missingReadPath(cwd: string, input: string, signal: AbortSignal): Promise<never> {
  const target = await resolveWritableWorkspacePath(cwd, input);
  let parent = dirname(target.relative);
  let wanted = basename(target.relative).toLowerCase();
  while (true) {
    signal.throwIfAborted();
    let directory;
    try {
      directory = await resolveExistingWorkspacePath(cwd, parent);
    } catch (error) {
      if (parent === "." || !(error instanceof CodingToolError) || error.code !== "CODING_TOOL_PATH_NOT_FOUND")
        throw error;
    }
    if (directory === undefined || !(await stat(directory.absolute)).isDirectory()) {
      wanted = basename(parent).toLowerCase();
      parent = dirname(parent);
      continue;
    }
    const matches: { score: number; name: string }[] = [];
    for await (const entry of await opendir(directory.absolute)) {
      signal.throwIfAborted();
      if (entry.isSymbolicLink()) continue;
      const candidate = entry.name.toLowerCase();
      const score = candidate === wanted ? 0 : stem(candidate) === stem(wanted) ? 1 : distance(candidate, wanted) + 1;
      if (score > 3) continue;
      matches.push({ score, name: entry.name });
      matches.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
      if (matches.length > 5) matches.pop();
    }
    const hint = matches.map(({ name }) => JSON.stringify(parent === "." ? name : `${parent}/${name}`)).join(", ");
    throw new CodingToolError(
      "CODING_TOOL_PATH_NOT_FOUND",
      `Path not found: ${input}${hint ? `\nDid you mean ${hint}?` : ""}`,
    );
  }
}

function stem(name: string): string {
  return basename(name, extname(name));
}

function distance(left: string, right: string): number {
  if (Math.abs(left.length - right.length) > 2) return 3;
  let row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let index = 0; index < left.length; index++) {
    const next = [index + 1];
    for (let column = 0; column < right.length; column++) {
      next.push(
        Math.min(
          (row[column + 1] ?? 3) + 1,
          (next[column] ?? 3) + 1,
          (row[column] ?? 3) + Number(left[index] !== right[column]),
        ),
      );
    }
    row = next;
  }
  return row.at(-1) ?? 3;
}

export async function imageMediaType(file: string, signal: AbortSignal): Promise<string | undefined> {
  signal.throwIfAborted();
  const handle = await open(file, "r");
  try {
    const bytes = Buffer.alloc(12);
    const { bytesRead } = await handle.read(bytes);
    const signature = bytes.subarray(0, bytesRead);
    if (signature.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png";
    if (signature.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
    if (["GIF87a", "GIF89a"].includes(signature.subarray(0, 6).toString("ascii"))) return "image/gif";
    if (signature.subarray(0, 4).toString("ascii") === "RIFF" && signature.subarray(8).toString("ascii") === "WEBP")
      return "image/webp";
    return undefined;
  } finally {
    await handle.close();
  }
}

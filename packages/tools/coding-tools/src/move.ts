import { lstat, readdir, rename } from "node:fs/promises";
import { basename, dirname } from "node:path";
import type { Tool } from "@sortedyuan/may/core";
import { z } from "zod";
import { CodingToolError } from "./errors.js";
import type { WorkspaceFileGuard } from "./guard.js";
import { mutationPath } from "./mutation-path.js";

const input = z.object({ from: z.string().min(1), to: z.string().min(1) }).strict();

/** @experimental */
export interface MoveToolInput {
  readonly from: string;
  readonly to: string;
}

/** @experimental */
export function createMoveTool(options: {
  readonly cwd: string;
  readonly guard?: WorkspaceFileGuard;
}): Tool<MoveToolInput, MoveToolInput> {
  return {
    name: "move",
    workspaceEffect: "write",
    description: "Move a regular workspace file to an unused destination.",
    inputSchema: z.toJSONSchema(input),
    parse: (value) => input.parse(value),
    async execute({ from, to }, context) {
      const source = await mutationPath(options.cwd, from);
      const destination = await mutationPath(options.cwd, to);
      const run = async () => {
        const current = await mutationPath(options.cwd, from);
        const target = await mutationPath(options.cwd, to);
        if (!current.exists || current.absolute !== source.absolute || target.absolute !== destination.absolute) {
          throw new CodingToolError("CODING_TOOL_PATH_NOT_FOUND", `Move source changed: ${from}`);
        }
        if (current.absolute === target.absolute) return { from: current.relative, to: target.relative };
        if (target.exists && !(await sameCaseInsensitiveEntry(current.absolute, target.absolute))) {
          throw new CodingToolError("CODING_TOOL_PATH_EXISTS", `Move destination already exists: ${to}`);
        }
        context.signal.throwIfAborted();
        await rename(current.absolute, target.absolute);
        return { from: current.relative, to: target.relative };
      };
      return options.guard === undefined ? run() : options.guard.runMany([source, destination], "write", run);
    },
  };
}

async function sameCaseInsensitiveEntry(source: string, destination: string): Promise<boolean> {
  if (process.platform !== "win32" && process.platform !== "darwin") return false;
  if (
    dirname(source).toLowerCase() !== dirname(destination).toLowerCase() ||
    source.toLowerCase() !== destination.toLowerCase()
  )
    return false;
  const entries = await readdir(dirname(source));
  if (entries.includes(basename(destination))) return false;
  const [left, right] = await Promise.all([lstat(source, { bigint: true }), lstat(destination, { bigint: true })]);
  return left.ino === right.ino && left.dev === right.dev;
}

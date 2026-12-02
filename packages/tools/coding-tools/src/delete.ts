import { unlink } from "node:fs/promises";
import type { Tool } from "@sortedyuan/may/core";
import { z } from "zod";
import { CodingToolError } from "./errors.js";
import type { WorkspaceFileGuard } from "./guard.js";
import { mutationPath } from "./mutation-path.js";

const input = z.object({ path: z.string().min(1) }).strict();

/** @experimental */
export function createDeleteTool(options: {
  readonly cwd: string;
  readonly guard?: WorkspaceFileGuard;
}): Tool<{ readonly path: string }, { readonly path: string }> {
  return {
    name: "delete",
    workspaceEffect: "write",
    description: "Delete a regular workspace file.",
    inputSchema: z.toJSONSchema(input),
    parse: (value) => input.parse(value),
    async execute({ path }, context) {
      const target = await mutationPath(options.cwd, path);
      const run = async () => {
        const current = await mutationPath(options.cwd, path);
        if (!current.exists || current.absolute !== target.absolute) {
          throw new CodingToolError("CODING_TOOL_PATH_NOT_FOUND", `File not found: ${path}`);
        }
        context.signal.throwIfAborted();
        await unlink(current.absolute);
        return { path: current.relative };
      };
      return options.guard === undefined ? run() : options.guard.runMany([target], "write", run);
    },
  };
}

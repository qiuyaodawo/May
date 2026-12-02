import { atomicWriteText } from "./atomic-write.js";
import type { Tool } from "@sortedyuan/may/core";
import { CodingToolError } from "./errors.js";
import { requirePositiveIntegerOption, requireString } from "./input.js";
import { assertTextWithinLimit, readTextFile } from "./text-file.js";
import { resolveExistingWorkspacePath } from "./workspace-path.js";
import { assertFileExistence, type WorkspaceFileGuard } from "./guard.js";
import { applyTextReplacement } from "./edit-matcher.js";
import { z } from "zod";
import type { WorkspaceFileFeedback, WorkspaceFileFeedbackResult } from "./file-feedback.js";

/** @experimental */
export const DEFAULT_EDIT_MAX_BYTES = 1024 * 1024;

/** @experimental */
export interface EditToolOptions {
  readonly cwd: string;
  readonly maxBytes?: number;
  readonly allowHardLinks?: boolean;
  /** 宿主守卫：在同一把文件锁内完成检查与修改。 */
  readonly guard?: WorkspaceFileGuard;
  readonly fileFeedback?: WorkspaceFileFeedback;
}

const replacement = z
  .object({ oldText: z.string().min(1), newText: z.string(), replaceAll: z.boolean().optional() })
  .strict();
const edits = z.array(replacement).min(1).max(128);
const editInput = z.union([
  replacement.extend({ path: z.string().min(1) }),
  z.object({ path: z.string().min(1), edits }).strict(),
]);

/** @experimental */
export interface EditToolReplacement {
  readonly oldText: string;
  readonly newText: string;
  readonly replaceAll?: boolean | undefined;
}

/** @experimental */
export type EditToolInput =
  | ({ readonly path: string } & EditToolReplacement)
  | { readonly path: string; readonly edits: readonly EditToolReplacement[] };

/** @experimental */
export interface EditToolOutput {
  readonly path: string;
  readonly replacements: number;
  readonly diagnostics?: WorkspaceFileFeedbackResult["diagnostics"];
}

export function parseEditInput(input: unknown): EditToolInput {
  const parsed = editInput.safeParse(input);
  if (!parsed.success) throw new CodingToolError("CODING_TOOL_INVALID_INPUT", `edit: ${parsed.error.message}`);
  requireString(parsed.data.path, "edit", "path");
  for (const entry of "edits" in parsed.data ? parsed.data.edits : [parsed.data]) {
    requireString(entry.oldText, "edit", "oldText");
  }
  return parsed.data;
}

export function applyEditInput(
  original: string,
  path: string,
  input: EditToolInput,
  assertSize: (text: string) => void,
  signal?: AbortSignal,
) {
  let updated = original;
  let replacements = 0;
  for (const entry of "edits" in input ? input.edits : [input]) {
    signal?.throwIfAborted();
    requireString(entry.oldText, "edit", "oldText");
    const result = applyTextReplacement(updated, path, entry.oldText, entry.newText, entry.replaceAll === true);
    updated = result.text;
    replacements += result.replacements;
    assertSize(updated);
  }
  return { updated, replacements };
}

/** @experimental */
export function createEditTool(options: EditToolOptions): Tool<EditToolInput, EditToolOutput> {
  const maxBytes = requirePositiveIntegerOption(options.maxBytes, DEFAULT_EDIT_MAX_BYTES, "maxBytes");

  return {
    name: "edit",
    description: "Apply one or more text replacements to a workspace file in one write.",
    workspaceEffect: "write",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1 },
        oldText: { type: "string", minLength: 1 },
        newText: { type: "string" },
        replaceAll: { type: "boolean" },
        edits: z.toJSONSchema(edits),
      },
      required: ["path"],
      additionalProperties: false,
    },
    parse: parseEditInput,
    async execute(input, context) {
      const file = await resolveExistingWorkspacePath(options.cwd, input.path, {
        allowHardLinks: options.allowHardLinks === true,
      });
      const edit = async () => {
        const original = await readTextFile(file.absolute, file.relative, maxBytes, context.signal);
        const { updated, replacements } = applyEditInput(
          original,
          file.relative,
          input,
          (text) => {
            assertTextWithinLimit(text, file.relative, maxBytes);
          },
          context.signal,
        );
        context.signal.throwIfAborted();
        await atomicWriteText(file.absolute, updated, context.signal);
        const ticket = options.fileFeedback?.record(file, updated);
        return { output: { path: file.relative, replacements }, content: updated, ticket };
      };
      const result =
        options.guard === undefined
          ? await edit()
          : await options.guard({
              tool: "edit",
              path: file,
              exists: await assertFileExistence(file, context.signal),
              run: edit,
            });
      if (result.ticket === undefined) return result.output;
      return { ...result.output, ...(await result.ticket.result(context.signal)) };
    },
  };
}

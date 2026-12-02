import { omitUndefined, type Tool } from "@sortedyuan/may/core";
import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { CodingToolError } from "./errors.js";
import { optionalPositiveInteger, requireObject, requirePositiveIntegerOption, requireString } from "./input.js";
import { readTextFile } from "./text-file.js";
import { resolveExistingWorkspacePath, type WorkspacePath } from "./workspace-path.js";
import type { WorkspaceFileGuard } from "./guard.js";
import { imageMediaType, missingReadPath } from "./read-path.js";
import { readWindow } from "./read-window.js";

/** @experimental */
export const DEFAULT_READ_MAX_BYTES = 1024 * 1024;
/** @experimental */
export const DEFAULT_READ_MAX_LINES = 2000;

/** @experimental */
export interface ReadToolOptions {
  readonly cwd: string;
  readonly maxBytes?: number;
  readonly maxLines?: number;
  readonly allowHardLinks?: boolean;
  readonly allowDirectories?: boolean;
  readonly detectImages?: boolean;
  /** 宿主守卫：在同一把文件锁内完成读取并记录版本。 */
  readonly guard?: WorkspaceFileGuard;
}

/** @experimental */
export interface ReadToolInput {
  readonly path: string;
  /** One-based line number. */
  readonly offset?: number;
  readonly limit?: number;
  readonly includeLineNumbers?: boolean;
  readonly includeFileHash?: boolean;
}

/** @experimental */
export interface ReadToolOutput {
  readonly path: string;
  readonly content: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly totalLines: number;
  readonly truncated: boolean;
  readonly fileHash?: string;
  readonly directory?: true;
  readonly image?: { readonly mediaType: string; readonly bytes: number };
}

/** @experimental */
export function createReadTool(options: ReadToolOptions): Tool<ReadToolInput, ReadToolOutput> {
  const maxBytes = requirePositiveIntegerOption(options.maxBytes, DEFAULT_READ_MAX_BYTES, "maxBytes");
  const maxLines = requirePositiveIntegerOption(options.maxLines, DEFAULT_READ_MAX_LINES, "maxLines");

  return {
    name: "read",
    workspaceEffect: "read",
    description: "Read a UTF-8 text file inside the workspace.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path relative to the workspace" },
        offset: { type: "integer", minimum: 1, description: "First line to read (one-based)" },
        limit: { type: "integer", minimum: 1, maximum: maxLines, description: "Maximum lines to return" },
        includeLineNumbers: { type: "boolean" },
        includeFileHash: { type: "boolean" },
      },
      required: ["path"],
      additionalProperties: false,
    },
    parse(input) {
      const value = requireObject(input, "read");
      const path = requireString(value.path, "read", "path");
      const offset = optionalPositiveInteger(value.offset, "read", "offset");
      const limit = optionalPositiveInteger(value.limit, "read", "limit");
      if (limit !== undefined && limit > maxLines) {
        throw new CodingToolError("CODING_TOOL_INVALID_INPUT", `read: limit must not exceed ${maxLines}`);
      }
      const includeLineNumbers = optionalBoolean(value.includeLineNumbers, "includeLineNumbers");
      const includeFileHash = optionalBoolean(value.includeFileHash, "includeFileHash");
      return omitUndefined({ path, offset, limit, includeLineNumbers, includeFileHash });
    },
    async execute(input, context) {
      const locate = (path: string) =>
        resolveExistingWorkspacePath(options.cwd, path, { allowHardLinks: options.allowHardLinks !== false });
      const literal = await locate(input.path).catch((error: unknown) => {
        if (!(error instanceof CodingToolError) || error.code !== "CODING_TOOL_PATH_NOT_FOUND") throw error;
        return undefined;
      });
      const anchor = literal === undefined ? /^\[(.+)#([a-f0-9]{4})\]$/iu.exec(input.path) : null;
      const path = anchor?.[1] ?? input.path;
      const file =
        literal ??
        (await (anchor === null
          ? missingReadPath(options.cwd, path, context.signal)
          : locate(path).catch((error: unknown) => {
              if (!(error instanceof CodingToolError) || error.code !== "CODING_TOOL_PATH_NOT_FOUND") throw error;
              return missingReadPath(options.cwd, path, context.signal);
            })));
      const offset = input.offset ?? 1;
      const limit = input.limit ?? maxLines;
      const withHash = (output: ReadToolOutput, digest: string): ReadToolOutput => {
        const tag = digest.slice(0, 4).toUpperCase();
        if (anchor !== null && tag !== anchor[2]?.toUpperCase()) {
          throw new CodingToolError("CODING_TOOL_READ_STALE", `read: file hash changed for ${file.relative}`);
        }
        return input.includeFileHash === true || anchor !== null
          ? { ...output, fileHash: `[${file.relative}#${tag}]` }
          : output;
      };
      const read = async () => {
        const information = await stat(file.absolute);
        if (options.allowDirectories === true && information.isDirectory() && anchor === null) {
          const entries = (await readdir(file.absolute, { withFileTypes: true }))
            .map((entry) => entry.name + (entry.isDirectory() ? "/" : ""))
            .sort();
          let bytes = 0;
          const selected = [];
          for (const entry of entries.slice(offset - 1, offset - 1 + limit)) {
            bytes += Buffer.byteLength(entry) + Number(selected.length > 0);
            if (bytes > maxBytes) break;
            selected.push(entry);
          }
          const content = selected.join("\n");
          return {
            output: {
              path: file.relative,
              content,
              directory: true as const,
              totalLines: entries.length,
              startLine: selected.length ? offset : 0,
              endLine: selected.length ? offset + selected.length - 1 : 0,
              truncated: selected.length < entries.length,
            },
            content,
          };
        }
        if (options.detectImages === true && information.isFile() && anchor === null) {
          const mediaType = await imageMediaType(file.absolute, context.signal);
          if (mediaType !== undefined) {
            return {
              output: {
                path: file.relative,
                content: "",
                startLine: 0,
                endLine: 0,
                totalLines: 0,
                truncated: false,
                image: { mediaType, bytes: information.size },
              },
              content: "",
            };
          }
        }
        if (
          information.isFile() &&
          information.size > maxBytes &&
          (input.offset !== undefined || input.limit !== undefined)
        ) {
          const { digest, ...window } = await readWindow(
            file.absolute,
            file.relative,
            offset,
            limit,
            maxBytes,
            input.includeLineNumbers === true,
            context.signal,
          );
          return { output: withHash({ path: file.relative, ...window }, digest), content: window.content };
        }
        const text = await readTextFile(file.absolute, file.relative, maxBytes, context.signal);
        if (input.includeLineNumbers === true) {
          const { digest, ...window } = await readWindow(
            Buffer.from(text),
            file.relative,
            offset,
            limit,
            maxBytes,
            true,
            context.signal,
          );
          return { output: withHash({ path: file.relative, ...window }, digest), content: text };
        }
        const lines = text === "" ? [] : text.split(/(?<=\n)|(?<=\r)(?!\n)/u);
        if (/[\r\n]$/u.test(text)) lines.push("");
        if (offset > Math.max(lines.length, 1)) {
          throw new CodingToolError(
            "CODING_TOOL_READ_RANGE",
            `read: offset ${offset} exceeds ${lines.length} lines in ${file.relative}`,
          );
        }
        const selected = lines.slice(offset - 1, offset - 1 + limit);
        const startLine = selected.length === 0 ? 0 : offset;
        const endLine = selected.length === 0 ? 0 : offset + selected.length - 1;
        return {
          output: withHash(
            {
              path: file.relative,
              content: selected
                .join("")
                .replace(/[\r\n]+$/u, (ending) =>
                  endLine === lines.length ? ending : ending.replace(/(?:\r\n|\r|\n)$/u, ""),
                ),
              startLine,
              endLine,
              totalLines: lines.length,
              truncated: startLine > 1 || endLine < lines.length,
            },
            input.includeFileHash === true || anchor !== null ? createHash("sha256").update(text).digest("hex") : "",
          ),
          /** 模型实际看到的内容，未截断。 */
          content: text,
        };
      };
      return options.guard === undefined
        ? (await read()).output
        : (
            await options.guard<{ readonly output: ReadToolOutput; readonly content: string }>({
              tool: "read",
              path: file,
              exists: true,
              run: read,
            })
          ).output;
    },
  };
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || typeof value === "boolean") return value;
  throw new CodingToolError("CODING_TOOL_INVALID_INPUT", `read: ${field} must be a boolean`);
}

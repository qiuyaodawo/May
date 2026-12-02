import { extname } from "node:path";
import { createGrepTool, type CodingExecutionEnvironment } from "@sortedyuan/coding-tools";

export type Occurrence = { readonly path: string; readonly line: number; readonly column: number };

const identifier = /[\p{ID_Continue}$]/u;

export function identifierAt(line: string, character: number): string | undefined {
  for (const match of line.matchAll(/[\p{ID_Start}_$][\p{ID_Continue}$]*/gu)) {
    if (match.index <= character && character < match.index + match[0].length) return match[0];
  }
  return undefined;
}

function key(path: string, line: number, column: number): string {
  return JSON.stringify([process.platform === "win32" ? path.toLowerCase() : path, line, column]);
}

export async function completenessWarning(
  execution: CodingExecutionEnvironment,
  extensions: readonly string[],
  symbol: string | undefined,
  known: readonly Occurrence[],
  signal: AbortSignal,
): Promise<string | undefined> {
  if (symbol === undefined || !/^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(symbol)) return undefined;
  const supported = new Set(extensions.map((extension) => extension.toLowerCase()));
  const glob =
    extensions.every((extension) => /^\.[a-z0-9]+$/iu.test(extension)) && extensions.length > 0
      ? extensions.length === 1
        ? `*${extensions[0]}`
        : `*{${extensions.join(",")}}`
      : undefined;
  const tool = createGrepTool({ cwd: execution.workspace, execution, maxResults: 2000, timeoutMs: 2000 });
  try {
    const search = await tool.execute(
      { pattern: symbol, literal: true, glob },
      {
        signal,
        runId: "lsp",
        step: 0,
        idempotencyKey: "lsp-completeness",
        toolCallId: "lsp-completeness",
        report() {},
      },
    );
    const covered = new Set(known.map((item) => key(item.path, item.line, item.column)));
    const missing = new Set<string>();
    for (const match of search.matches) {
      if (!supported.has(extname(match.file).toLowerCase())) continue;
      let position = match.text.indexOf(symbol);
      while (position >= 0) {
        const after = position + symbol.length;
        const before = [...match.text.slice(Math.max(0, position - 2), position)].at(-1) ?? "";
        const next = String.fromCodePoint(match.text.codePointAt(after) ?? 0);
        if (
          !identifier.test(before) &&
          !identifier.test(next) &&
          !covered.has(key(match.file, match.line, position + 1))
        ) {
          missing.add(`${match.file}:${match.line}:${position + 1}`);
        }
        position = match.text.indexOf(symbol, after);
      }
    }
    if (missing.size > 0) {
      return `Whole-word text search found ${missing.size}${search.truncated ? "+" : ""} additional occurrence(s). Check for unindexed uses or unrelated text at ${[...missing].slice(0, 8).join(", ")}.`;
    }
    return search.truncated ? "The whole-word text search reached its result limit." : undefined;
  } catch (error) {
    signal.throwIfAborted();
    return `Whole-word text search was unavailable: ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`;
  }
}

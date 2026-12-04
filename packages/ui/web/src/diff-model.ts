import { parsePatch } from "diff";
import type { UiFileDiff } from "@sortedyuan/ui-client";

/** @experimental */
export interface DiffCommentTarget {
  readonly filePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly side: "old" | "new";
  readonly excerpt: string;
}

/** @experimental */
export interface ParsedPatchRow {
  readonly kind: "hunk" | "added" | "removed" | "context";
  readonly oldLine: string;
  readonly newLine: string;
  readonly text: string;
}

/** @experimental */
export interface SplitPatchRow {
  readonly hunk?: string;
  readonly left?: ParsedPatchRow;
  readonly right?: ParsedPatchRow;
}

/** @experimental */
export function parsePatchRows(patch: string): ParsedPatchRow[] {
  const rows: ParsedPatchRow[] = [];
  const parsed = parsePatch(patch);
  const hasHunks = parsed.some((entry) => entry.hunks.length > 0);
  if (!hasHunks) {
    const trimmed = patch.replace(/\r?\n$/u, "");
    if (!trimmed) return rows;
    for (const line of trimmed.split(/\r?\n/u)) {
      rows.push({ kind: "context", oldLine: "", newLine: "", text: line });
    }
    return rows;
  }

  for (const entry of parsed) {
    if (entry.oldFileName) {
      rows.push({ kind: "context", oldLine: "", newLine: "", text: `--- ${entry.oldFileName}` });
    }
    if (entry.newFileName) {
      rows.push({ kind: "context", oldLine: "", newLine: "", text: `+++ ${entry.newFileName}` });
    }
    for (const hunk of entry.hunks) {
      rows.push({
        kind: "hunk",
        oldLine: "",
        newLine: "",
        text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      });
      let oldNum = hunk.oldStart;
      let newNum = hunk.newStart;
      for (const line of hunk.lines) {
        if (line.startsWith("+")) {
          rows.push({ kind: "added", oldLine: "", newLine: String(newNum++), text: line });
        } else if (line.startsWith("-")) {
          rows.push({ kind: "removed", oldLine: String(oldNum++), newLine: "", text: line });
        } else if (line.startsWith("\\")) {
          rows.push({ kind: "context", oldLine: "", newLine: "", text: line });
        } else {
          rows.push({ kind: "context", oldLine: String(oldNum++), newLine: String(newNum++), text: line });
        }
      }
    }
  }
  return rows;
}

/** @experimental */
export function pairSplitRows(rows: readonly ParsedPatchRow[]): SplitPatchRow[] {
  const result: SplitPatchRow[] = [];
  let i = 0;
  while (i < rows.length) {
    const row = rows[i];
    if (!row) break;
    if (row.kind === "hunk") {
      result.push({ hunk: row.text });
      i += 1;
      continue;
    }
    if (row.kind === "context") {
      result.push({ left: row, right: row });
      i += 1;
      continue;
    }
    const removed: ParsedPatchRow[] = [];
    const added: ParsedPatchRow[] = [];
    while (i < rows.length && rows[i]?.kind === "removed") {
      const item = rows[i++];
      if (item) removed.push(item);
    }
    while (i < rows.length && rows[i]?.kind === "added") {
      const item = rows[i++];
      if (item) added.push(item);
    }
    const count = Math.max(removed.length, added.length);
    for (let k = 0; k < count; k++) {
      const left = removed[k];
      const right = added[k];
      result.push({
        ...(left ? { left } : {}),
        ...(right ? { right } : {}),
      });
    }
  }
  return result;
}

/** @experimental */
export function resolveRowLine(row: ParsedPatchRow): { readonly side: "old" | "new"; readonly line: number } | null {
  if (row.kind === "removed" && row.oldLine) return { side: "old", line: Number(row.oldLine) };
  if (row.newLine) return { side: "new", line: Number(row.newLine) };
  if (row.oldLine) return { side: "old", line: Number(row.oldLine) };
  return null;
}

/** @experimental */
export function computeDiffCommentTarget(options: {
  readonly filePath: string;
  readonly side: "old" | "new";
  readonly lineNum: number;
  readonly lineText: string;
  readonly shiftKey: boolean;
  readonly previous?: DiffCommentTarget | undefined;
  readonly parsedRows: readonly ParsedPatchRow[];
}): DiffCommentTarget {
  const { filePath, side, lineNum, lineText, shiftKey, previous, parsedRows } = options;
  if (shiftKey && previous && previous.filePath === filePath && previous.side === side) {
    const startLine = Math.min(previous.startLine, lineNum);
    const endLine = Math.max(previous.endLine, lineNum);
    const excerpt = parsedRows
      .filter((row) => {
        const num = Number(side === "old" ? row.oldLine : row.newLine);
        return Number.isFinite(num) && num >= startLine && num <= endLine;
      })
      .map((row) => row.text)
      .join("\n");
    return {
      filePath,
      startLine,
      endLine,
      side,
      excerpt: excerpt || lineText,
    };
  }
  return {
    filePath,
    startLine: lineNum,
    endLine: lineNum,
    side,
    excerpt: lineText,
  };
}

/** @experimental */
export function summarizeDiffFiles(files: readonly Pick<UiFileDiff, "additions" | "deletions">[]): {
  readonly additions: number;
  readonly deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return { additions, deletions };
}

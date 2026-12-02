import { diffChars, type Change } from "diff";
import type { PointerEvent, RenderResult } from "../component.js";
import { highlightTextRow, textRowOffset, type TextRow } from "../text-selection.js";

export interface TextAnchor {
  readonly sourceId: string;
  readonly offset: number;
}

export function changedOffset(changes: readonly Change[], offset: number, affinity: "left" | "right"): number {
  let previous = 0;
  let current = 0;
  for (const change of changes) {
    if (change.added) {
      if (previous === offset && affinity === "left") return current;
      current += change.value.length;
      continue;
    }
    const end = previous + change.value.length;
    if (offset < end || (offset === end && affinity === "left")) {
      return current + (change.removed ? 0 : offset - previous);
    }
    previous = end;
    if (!change.removed) current += change.value.length;
  }
  return current;
}

/** Tracks pointer-based text selection across rendered transcript entries. */
export class TranscriptSelectionController {
  private textRows: readonly (TextRow | undefined)[] = [];
  private readonly sources = new Map<string, readonly TextRow[]>();
  private selectionStart: TextAnchor | undefined;
  private selectionEnd: TextAnchor | undefined;
  private dragging = false;

  clear(): void {
    this.selectionStart = undefined;
    this.selectionEnd = undefined;
    this.dragging = false;
  }

  dispose(): void {
    this.clear();
    this.textRows = [];
    this.sources.clear();
  }

  selectedText(orderedEntryIds: readonly string[]): string {
    const range = this.selectionRange(orderedEntryIds);
    if (range === undefined) return "";
    return range.sources
      .slice(range.startIndex, range.endIndex + 1)
      .map((source, index) => {
        const start = index === 0 ? range.start.offset : 0;
        const end = index === range.endIndex - range.startIndex ? range.end.offset : source.source.length;
        return source.source.slice(start, end);
      })
      .join("\n\n");
  }

  handlePointer(event: PointerEvent): boolean {
    if (event.type === "down" && event.button !== 0) return false;
    if (event.type !== "down" && !this.dragging) return false;
    const anchor = this.pointerAnchor(event.x, event.y);
    if (anchor === undefined) {
      if (event.type === "down") this.clear();
      if (event.type === "up") this.dragging = false;
      return false;
    }
    if (event.type === "down") {
      if (!event.shift || this.selectionStart === undefined) this.selectionStart = anchor;
      this.dragging = true;
    }
    this.selectionEnd = anchor;
    if (event.type === "up") this.dragging = false;
    return true;
  }

  rememberSources(id: string, result: RenderResult, orderedEntryIds: readonly string[]): void {
    const unique = new Map<string, TextRow>();
    for (const row of result.textRows ?? []) if (row !== undefined) unique.set(row.sourceId, row);
    for (const previous of this.sources.get(id) ?? []) {
      const current = unique.get(previous.sourceId);
      if (current === undefined || current.source.startsWith(previous.source)) continue;
      const range = this.selectionRange(orderedEntryIds);
      if (
        range === undefined ||
        (this.selectionStart?.sourceId !== current.sourceId && this.selectionEnd?.sourceId !== current.sourceId)
      )
        continue;
      const changes = diffChars(previous.source, current.source);
      const update = (anchor: TextAnchor | undefined): TextAnchor | undefined =>
        anchor?.sourceId !== current.sourceId
          ? anchor
          : { ...anchor, offset: changedOffset(changes, anchor.offset, anchor === range.start ? "right" : "left") };
      this.selectionStart = update(this.selectionStart);
      this.selectionEnd = update(this.selectionEnd);
    }
    this.sources.set(id, [...unique.values()]);
  }

  highlight(result: RenderResult, orderedEntryIds: readonly string[]): RenderResult {
    this.textRows = result.textRows ?? [];
    const activeIds = new Set(orderedEntryIds);
    for (const id of this.sources.keys()) if (!activeIds.has(id)) this.sources.delete(id);
    const range = this.selectionRange(orderedEntryIds);
    if (range === undefined) return result;
    const sources = new Map(range.sources.map((source, index) => [source.sourceId, index]));
    return {
      ...result,
      lines: result.lines.map((line, index) => {
        const row = this.textRows[index];
        const sourceIndex = row === undefined ? undefined : sources.get(row.sourceId);
        if (
          row === undefined ||
          sourceIndex === undefined ||
          sourceIndex < range.startIndex ||
          sourceIndex > range.endIndex
        )
          return line;
        return highlightTextRow(
          line,
          row,
          sourceIndex === range.startIndex ? range.start.offset : 0,
          sourceIndex === range.endIndex ? range.end.offset : row.source.length,
        );
      }),
    };
  }

  private pointerAnchor(x: number, y: number): TextAnchor | undefined {
    if (this.textRows.length === 0) return undefined;
    const rowIndex = Math.max(0, Math.min(this.textRows.length - 1, y));
    const row = this.textRows[rowIndex];
    if (row !== undefined) return { sourceId: row.sourceId, offset: textRowOffset(row, x) };
    for (let index = rowIndex + 1; index < this.textRows.length; index++) {
      const next = this.textRows[index];
      if (next !== undefined) return { sourceId: next.sourceId, offset: next.start };
    }
    for (let index = rowIndex - 1; index >= 0; index--) {
      const previous = this.textRows[index];
      if (previous !== undefined) return { sourceId: previous.sourceId, offset: previous.end };
    }
    return undefined;
  }

  private selectionRange(orderedEntryIds: readonly string[]) {
    const sources = orderedEntryIds.flatMap((id) => this.sources.get(id) ?? []);
    const first = this.selectionStart;
    const last = this.selectionEnd;
    if (first === undefined || last === undefined) return undefined;
    const firstIndex = sources.findIndex((row) => row.sourceId === first.sourceId);
    const lastIndex = sources.findIndex((row) => row.sourceId === last.sourceId);
    if (firstIndex < 0 || lastIndex < 0) return undefined;
    const forward = firstIndex < lastIndex || (firstIndex === lastIndex && first.offset <= last.offset);
    return {
      sources,
      start: forward ? first : last,
      end: forward ? last : first,
      startIndex: forward ? firstIndex : lastIndex,
      endIndex: forward ? lastIndex : firstIndex,
    };
  }
}

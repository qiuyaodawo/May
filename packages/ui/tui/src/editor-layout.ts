import sliceAnsi from "slice-ansi";
import stringWidth from "string-width";
import type { CursorPosition, PointerEvent, RenderSize } from "./component.js";
import { styleText, type TextStyle } from "./theme.js";

interface EditorCell {
  readonly index: number;
  readonly x: number;
  readonly width: number;
}

interface EditorRow {
  readonly start: number;
  readonly end: number;
  readonly cells: readonly EditorCell[];
}

export interface EditorLayout {
  readonly lines: readonly string[];
  readonly rows: readonly EditorRow[];
  readonly positions: readonly CursorPosition[];
}

export function layoutEditor(
  graphemes: readonly string[],
  width: number,
  firstPrompt: string,
  continuationPrompt: string,
  selection: readonly [number, number],
  selectionStyle: TextStyle,
  formatGrapheme?: (grapheme: string) => string | undefined,
): EditorLayout {
  const lines: string[] = [];
  const rows: EditorRow[] = [];
  const positions: CursorPosition[] = [];
  let prompt = fitPrefix(firstPrompt, width);
  let line = prompt;
  let lineWidth = stringWidth(prompt);
  let promptWidth = lineWidth;
  let rowStart = 0;
  let cells: EditorCell[] = [];

  const nextLine = (end: number, start = end): void => {
    lines.push(line);
    rows.push({ start: rowStart, end, cells });
    rowStart = start;
    cells = [];
    prompt = fitPrefix(continuationPrompt, width);
    line = prompt;
    lineWidth = stringWidth(prompt);
    promptWidth = lineWidth;
  };

  for (let index = 0; index < graphemes.length; index++) {
    const grapheme = graphemes[index]!;
    if (grapheme === "\n") {
      positions[index] = { x: Math.min(lineWidth, width - 1), y: lines.length };
      if (index >= selection[0] && index < selection[1] && lineWidth < width) {
        line += styleText(" ", selectionStyle);
      }
      nextLine(index, index + 1);
      continue;
    }
    const custom = formatGrapheme?.(grapheme);
    let displayed = custom ?? displayGrapheme(grapheme);
    let graphemeWidth = stringWidth(displayed);
    if (lineWidth + graphemeWidth > width && lineWidth > promptWidth) nextLine(index);
    if (lineWidth + graphemeWidth > width) {
      if (custom !== undefined) {
        const available = Math.max(1, width - lineWidth);
        displayed = sliceAnsi(custom, 0, available);
        graphemeWidth = stringWidth(displayed);
      } else {
        displayed = "\uFFFD";
        graphemeWidth = 1;
      }
    }
    positions[index] = { x: lineWidth, y: lines.length };
    cells.push({ index, x: lineWidth, width: graphemeWidth });
    line += index >= selection[0] && index < selection[1] ? styleText(displayed, selectionStyle) : displayed;
    lineWidth += graphemeWidth;
  }
  if (lineWidth >= width) nextLine(graphemes.length);
  positions[graphemes.length] = { x: lineWidth, y: lines.length };
  lines.push(line);
  rows.push({ start: rowStart, end: graphemes.length, cells });
  return { lines, rows, positions };
}

export function indexAt(row: EditorRow, column: number): number {
  for (const cell of row.cells) {
    if (column < cell.x + cell.width / 2) return cell.index;
  }
  return row.end;
}

export function indexAtColumn(
  graphemes: readonly string[],
  start: number,
  end: number,
  column: number,
  formatGrapheme?: (grapheme: string) => string | undefined,
): number {
  let width = 0;
  for (let index = start; index < end; index++) {
    const grapheme = graphemes[index]!;
    const next = stringWidth(formatGrapheme?.(grapheme) ?? displayGrapheme(grapheme));
    if (column < width + next / 2) return index;
    width += next;
  }
  return end;
}

export function fitPrefix(value: string, width: number): string {
  if (width <= 1) return "";
  return sliceAnsi(value.replace(/[\r\n]/gu, ""), 0, width - 1);
}

export function displayGrapheme(value: string): string {
  if (value === "\t") return "  ";
  if (/^[\u0000-\u001f\u007f-\u009f]$/u.test(value)) return "\uFFFD";
  return value;
}

export function segmentGraphemes(value: string): string[] {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return [...segmenter.segment(value)].map((part) => part.segment);
}

export function lineStart(graphemes: readonly string[], cursor: number): number {
  for (let index = cursor - 1; index >= 0; index--) {
    if (graphemes[index] === "\n") return index + 1;
  }
  return 0;
}

export function lineEnd(graphemes: readonly string[], cursor: number): number {
  for (let index = cursor; index < graphemes.length; index++) {
    if (graphemes[index] === "\n") return index;
  }
  return graphemes.length;
}

export class EditorDragScroller {
  private dragging = false;
  private pointer: PointerEvent | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  get active(): boolean {
    return this.dragging;
  }

  start(): void {
    this.dragging = true;
  }

  update(event: PointerEvent, size: RenderSize | undefined, onTick: (pointer: PointerEvent) => void): void {
    this.pointer = event;
    const height = size?.height ?? 0;
    if (event.y >= 0 && event.y < height) {
      this.clearTimer();
      return;
    }
    this.timer ??= setInterval(() => {
      if (!this.dragging || this.pointer === undefined) return;
      onTick(this.pointer);
    }, 60);
    this.timer.unref();
  }

  stop(): void {
    this.dragging = false;
    this.pointer = undefined;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }
}

export class EditorClipboardQueue {
  private pending: Promise<void> = Promise.resolve();

  wait(): Promise<void> {
    return this.pending;
  }

  enqueue(operation: () => Promise<void>, onError?: (error: unknown) => void): void {
    this.pending = this.pending.then(operation, operation);
    this.pending.catch((error: unknown) => {
      if (onError !== undefined) onError(error);
      else
        queueMicrotask(() => {
          throw error;
        });
    });
  }
}

export interface EditorActionHandlers {
  moveCursor(offset: number, extend?: boolean): void;
  moveVertical(direction: -1 | 1, extend?: boolean): void;
  moveLineStart(extend?: boolean): void;
  moveLineEnd(extend?: boolean): void;
  moveStart(extend?: boolean): void;
  moveEnd(extend?: boolean): void;
  moveWord(direction: -1 | 1, extend?: boolean): void;
  selectAll(): void;
  copy(cut: boolean): void;
  paste(): void;
  backspace(): void;
  deleteForward(): void;
  deleteWordBackward(): void;
  insert(value: string): void;
  submit(): void;
}

export function dispatchEditorAction(
  action: import("./editor-keymap.js").EditorAction,
  actions: typeof import("./editor-keymap.js").EDITOR_ACTIONS,
  h: EditorActionHandlers,
): void {
  switch (action) {
    case actions.left:
      h.moveCursor(-1);
      break;
    case actions.right:
      h.moveCursor(1);
      break;
    case actions.selectLeft:
      h.moveCursor(-1, true);
      break;
    case actions.selectRight:
      h.moveCursor(1, true);
      break;
    case actions.up:
      h.moveVertical(-1);
      break;
    case actions.down:
      h.moveVertical(1);
      break;
    case actions.selectUp:
      h.moveVertical(-1, true);
      break;
    case actions.selectDown:
      h.moveVertical(1, true);
      break;
    case actions.lineStart:
      h.moveLineStart();
      break;
    case actions.lineEnd:
      h.moveLineEnd();
      break;
    case actions.selectLineStart:
      h.moveLineStart(true);
      break;
    case actions.selectLineEnd:
      h.moveLineEnd(true);
      break;
    case actions.start:
      h.moveStart();
      break;
    case actions.end:
      h.moveEnd();
      break;
    case actions.selectStart:
      h.moveStart(true);
      break;
    case actions.selectEnd:
      h.moveEnd(true);
      break;
    case actions.wordLeft:
      h.moveWord(-1);
      break;
    case actions.wordRight:
      h.moveWord(1);
      break;
    case actions.selectWordLeft:
      h.moveWord(-1, true);
      break;
    case actions.selectWordRight:
      h.moveWord(1, true);
      break;
    case actions.selectAll:
      h.selectAll();
      break;
    case actions.copy:
      h.copy(false);
      break;
    case actions.cut:
      h.copy(true);
      break;
    case actions.paste:
      h.paste();
      break;
    case actions.backspace:
      h.backspace();
      break;
    case actions.delete:
      h.deleteForward();
      break;
    case actions.deleteWord:
      h.deleteWordBackward();
      break;
    case actions.newline:
      h.insert("\n");
      break;
    case actions.tab:
      h.insert("\t");
      break;
    case actions.submit:
      h.submit();
      break;
    default:
      throw new Error(`Unknown editor action: ${String(action)}`);
  }
}

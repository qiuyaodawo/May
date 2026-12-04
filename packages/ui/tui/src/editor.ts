import type { KeyBindingDefinition, KeyStroke } from "./keybindings/index.js";
import sliceAnsi from "slice-ansi";
import stringWidth from "string-width";
import type { FocusTarget, InteractiveComponent, PointerEvent, RenderResult, RenderSize } from "./component.js";
import type { Clipboard } from "./clipboard.js";
import { normalizeValue, type EditorHistory } from "./editor-history.js";
import { createEditorKeymap, EDITOR_ACTIONS, type EditorAction } from "./editor-keymap.js";
import {
  dispatchEditorAction,
  displayGrapheme,
  EditorClipboardQueue,
  EditorDragScroller,
  fitPrefix,
  indexAt,
  indexAtColumn,
  layoutEditor,
  lineEnd,
  lineStart,
  segmentGraphemes,
  type EditorLayout,
} from "./editor-layout.js";
import { PasteFoldManager, type PasteFoldChip, type PasteFoldOptions } from "./paste-fold.js";
import { styleText, type TextStyle } from "./theme.js";

/** @experimental */
export interface EditorOptions {
  readonly value?: string;
  readonly prompt?: string;
  readonly continuationPrompt?: string;
  readonly placeholder?: string;
  readonly promptStyle?: TextStyle;
  readonly placeholderStyle?: TextStyle;
  readonly history?: EditorHistory;
  readonly onChange?: (value: string) => void;
  /** Optional paste interceptor; return true to consume the paste without inserting into the buffer. */
  readonly onPaste?: (value: string) => boolean;
  readonly clipboard?: Clipboard;
  readonly onInvalidate?: () => void;
  readonly onError?: (error: unknown) => void;
  readonly keybindings?: readonly KeyBindingDefinition[];
  readonly selectionStyle?: TextStyle;
  /** Smart paste folding for large multi-line pastes. Defaults to enabled (`true`). */
  readonly foldPastes?: boolean | PasteFoldOptions;
  /** 未提供时，Enter 插入换行。Shift+Enter 始终插入换行。 */
  readonly onSubmit?: (value: string) => void;
}

/** @experimental */
export class Editor implements InteractiveComponent, FocusTarget {
  private graphemes: string[];
  private cursorIndex: number;
  private selectionAnchor: number | undefined;
  private focused = false;
  private prompt: string;
  private continuationPrompt: string;
  private placeholderStyle: TextStyle | undefined;
  private readonly keymap;
  private readonly pasteFolds: PasteFoldManager;
  private revision = 0;
  private layout: EditorLayout | undefined;
  private renderSize: RenderSize | undefined;
  private viewportStart = 0;
  private preferredColumn: number | undefined;
  private readonly dragScroller = new EditorDragScroller();
  private readonly clipboardQueue = new EditorClipboardQueue();
  private disposed = false;

  constructor(private readonly options: EditorOptions = {}) {
    this.graphemes = segmentGraphemes(normalizeValue(options.value ?? ""));
    this.cursorIndex = this.graphemes.length;
    this.keymap = createEditorKeymap(options.keybindings);
    this.pasteFolds = new PasteFoldManager(options.foldPastes ?? true);
    this.prompt = styleText(options.prompt ?? "> ", options.promptStyle);
    this.continuationPrompt = styleText(options.continuationPrompt ?? "  ", options.promptStyle);
    this.placeholderStyle = options.placeholderStyle;
  }

  get value(): string {
    return this.pasteFolds.expandGraphemes(this.graphemes);
  }

  get foldedPastes(): readonly PasteFoldChip[] {
    return this.pasteFolds.activeChips;
  }

  get cursor(): number {
    return this.cursorIndex;
  }

  /** Code-unit offset of the cursor inside the expanded `value`. */
  get valueCursorOffset(): number {
    return this.pasteFolds.expandGraphemes(this.graphemes.slice(0, this.cursorIndex)).length;
  }

  get hasSelection(): boolean {
    return this.selectionAnchor !== undefined && this.selectionAnchor !== this.cursorIndex;
  }

  get selectedText(): string {
    const [start, end] = this.selectionRange();
    return this.pasteFolds.expandGraphemes(this.graphemes.slice(start, end));
  }

  setStyles(styles: { readonly promptStyle?: TextStyle; readonly placeholderStyle?: TextStyle }): void {
    this.prompt = styleText(this.options.prompt ?? "> ", styles.promptStyle);
    this.continuationPrompt = styleText(this.options.continuationPrompt ?? "  ", styles.promptStyle);
    this.placeholderStyle = styles.placeholderStyle;
    this.revision += 1;
  }

  clearSelection(): void {
    if (this.selectionAnchor === undefined) return;
    this.selectionAnchor = undefined;
    this.revision += 1;
  }

  selectAll(): void {
    this.selectionAnchor = 0;
    this.moveTo(this.graphemes.length, true);
    this.revision += 1;
  }

  resetKeybindings(): void {
    this.keymap.reset();
  }

  waitForPendingClipboard(): Promise<void> {
    return this.clipboardQueue.wait();
  }

  setValue(value: string, cursor = segmentGraphemes(normalizeValue(value)).length): void {
    this.pasteFolds.clear();
    this.graphemes = segmentGraphemes(normalizeValue(value));
    this.cursorIndex = clamp(cursor, 0, this.graphemes.length);
    this.clearSelection();
    this.preferredColumn = undefined;
    this.dragScroller.stop();
    this.keymap.reset();
    this.options.history?.reset();
    this.changed();
  }

  setFocused(focused: boolean): void {
    if (this.focused === focused) return;
    this.focused = focused;
    this.dragScroller.stop();
    this.keymap.reset();
    this.revision += 1;
  }

  handleKey(stroke: KeyStroke): boolean {
    if (!this.focused || this.disposed) return false;
    this.dragScroller.stop();
    if (stroke.key === "paste") {
      this.keymap.reset();
      if (stroke.text === undefined) return false;
      this.insertPasted(stroke.text);
      return true;
    }
    const match = this.keymap.resolve(stroke, this.hasSelection ? ["editor", "editor.selection"] : ["editor"]);
    if (match.type === "pending") return true;
    if (match.type === "action") {
      this.performAction(match.action as EditorAction);
      return true;
    }
    if (stroke.text === undefined || stroke.ctrl || stroke.alt || stroke.meta) return false;
    this.insert(stroke.text);
    return true;
  }

  handleKeyResult(stroke: KeyStroke): { readonly consumed: boolean; readonly redraw: boolean } {
    const revision = this.revision;
    const consumed = this.handleKey(stroke);
    return { consumed, redraw: this.revision !== revision };
  }

  handlePointer(event: PointerEvent): boolean {
    if (this.disposed || this.layout === undefined || this.renderSize === undefined) return false;
    if (event.type === "down") {
      if (event.button !== 0) return false;
      this.setFocused(true);
      this.keymap.reset();
      this.moveTo(this.pointerIndex(event.x, event.y), event.shift);
      if (this.selectionAnchor === undefined) this.selectionAnchor = this.cursorIndex;
      this.dragScroller.start();
      return true;
    }
    if (!this.dragScroller.active) return false;
    this.moveTo(this.pointerIndex(event.x, event.y), true);
    if (event.type === "up") this.dragScroller.stop();
    else {
      this.dragScroller.update(event, { width: this.renderSize.width, height: this.renderSize.height }, (pointer) => {
        if (this.renderSize === undefined) return;
        const revision = this.revision;
        this.moveTo(this.pointerIndex(pointer.x, pointer.y), true);
        if (this.revision !== revision) {
          this.render(this.renderSize);
          this.options.onInvalidate?.();
        }
      });
    }
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.dragScroller.stop();
    this.keymap.reset();
    this.pasteFolds.clear();
    this.revision += 1;
  }

  render(size: RenderSize): RenderResult {
    const formatChip = (grapheme: string): string | undefined => this.pasteFolds.displayGrapheme(grapheme);
    const rendered = layoutEditor(
      this.graphemes,
      size.width,
      this.prompt,
      this.continuationPrompt,
      this.selectionRange(),
      this.options.selectionStyle ?? { inverse: true },
      formatChip,
    );
    this.layout = rendered;
    this.renderSize = size;
    let lines = rendered.lines;
    let cursor = rendered.positions[this.cursorIndex] ?? { x: 0, y: 0 };
    if (this.graphemes.length === 0 && this.options.placeholder !== undefined) {
      const prefix = fitPrefix(this.prompt, size.width);
      lines = [
        sliceAnsi(
          `${prefix}${styleText(this.options.placeholder.replace(/[\r\n]+/gu, " "), this.placeholderStyle)}`,
          0,
          size.width,
        ),
      ];
      cursor = { x: stringWidth(prefix), y: 0 };
    }

    this.viewportStart = clamp(this.viewportStart, Math.max(0, cursor.y - size.height + 1), cursor.y);
    this.viewportStart = Math.min(this.viewportStart, Math.max(0, lines.length - size.height));
    const visibleLines = lines.slice(this.viewportStart, this.viewportStart + size.height);
    return {
      lines: visibleLines,
      cursor: {
        x: cursor.x,
        y: cursor.y - this.viewportStart,
        visible: this.focused,
      },
    };
  }

  performAction(action: EditorAction): void {
    dispatchEditorAction(action, EDITOR_ACTIONS, {
      moveCursor: (offset, extend) => this.moveCursor(offset, extend),
      moveVertical: (direction, extend) => this.moveVertical(direction, extend),
      moveLineStart: (extend) => this.moveTo(lineStart(this.graphemes, this.cursorIndex), extend),
      moveLineEnd: (extend) => this.moveTo(lineEnd(this.graphemes, this.cursorIndex), extend),
      moveStart: (extend) => this.moveTo(0, extend),
      moveEnd: (extend) => this.moveTo(this.graphemes.length, extend),
      moveWord: (direction, extend) => this.moveWord(direction, extend),
      selectAll: () => this.selectAll(),
      copy: (cut) => this.copy(cut),
      paste: () => this.paste(),
      backspace: () => {
        this.backspace();
      },
      deleteForward: () => {
        this.deleteForward();
      },
      deleteWordBackward: () => {
        this.deleteWordBackward();
      },
      insert: (value) => {
        this.insert(value);
      },
      submit: () => {
        if (this.options.onSubmit === undefined) this.insert("\n");
        else {
          const value = this.value;
          this.options.history?.record(value);
          this.options.onSubmit(value);
        }
      },
    });
  }

  private insertPasted(raw: string): boolean {
    if (this.options.onPaste?.(raw) === true) return true;
    const resolution = this.pasteFolds.resolvePaste(this.graphemes, this.cursorIndex, this.hasSelection, raw);
    if (resolution.kind === "expanded") {
      const inserted = segmentGraphemes(resolution.text);
      this.graphemes.splice(resolution.replaceIndex, 1, ...inserted);
      this.cursorIndex = resolution.replaceIndex + inserted.length;
      this.selectionAnchor = undefined;
      this.preferredColumn = undefined;
      this.changed();
      return true;
    }
    if (resolution.kind === "folded") {
      const [start, end] = this.selectionRange();
      this.graphemes.splice(start, end - start, resolution.chip.token);
      this.cursorIndex = start + 1;
      this.selectionAnchor = undefined;
      this.preferredColumn = undefined;
      this.changed();
      return true;
    }
    return this.insert(resolution.text);
  }

  private insert(value: string): boolean {
    const inserted = segmentGraphemes(normalizeValue(value));
    if (inserted.length === 0) return false;
    const [start, end] = this.selectionRange();
    this.graphemes.splice(start, end - start, ...inserted);
    this.cursorIndex = start + inserted.length;
    this.selectionAnchor = undefined;
    this.preferredColumn = undefined;
    this.changed();
    return true;
  }

  private backspace(): boolean {
    if (this.deleteSelection()) return true;
    if (this.cursorIndex === 0) return false;
    this.selectionAnchor = undefined;
    this.graphemes.splice(this.cursorIndex - 1, 1);
    this.cursorIndex -= 1;
    this.changed();
    return true;
  }

  private deleteForward(): boolean {
    if (this.deleteSelection()) return true;
    if (this.cursorIndex >= this.graphemes.length) return false;
    this.selectionAnchor = undefined;
    this.graphemes.splice(this.cursorIndex, 1);
    this.changed();
    return true;
  }

  private moveCursor(offset: number, extend = false): void {
    const [start, end] = this.selectionRange();
    this.moveTo(!extend && this.hasSelection ? (offset < 0 ? start : end) : this.cursorIndex + offset, extend);
  }

  private moveTo(next: number, extend = false, preserveColumn = false): void {
    const previous = this.cursorIndex;
    const anchor = this.selectionAnchor;
    if (extend) this.selectionAnchor ??= previous;
    else this.selectionAnchor = undefined;
    this.cursorIndex = clamp(next, 0, this.graphemes.length);
    if (!preserveColumn) this.preferredColumn = undefined;
    if (this.cursorIndex !== previous || this.selectionAnchor !== anchor) this.revision += 1;
  }

  private moveVertical(direction: -1 | 1, extend = false): void {
    const hadSelection = this.hasSelection;
    if (this.layout !== undefined) {
      const position = this.layout.positions[this.cursorIndex];
      if (position !== undefined) {
        const nextRow = position.y + direction;
        const targetRow = this.layout.rows[nextRow];
        if (targetRow !== undefined) {
          this.preferredColumn ??= position.x;
          this.moveTo(indexAt(targetRow, this.preferredColumn), extend, true);
          return;
        }
        this.moveTo(this.cursorIndex, extend, true);
        if (!extend && !hadSelection) this.navigateHistory(direction);
        return;
      }
    }
    const formatChip = (grapheme: string): string | undefined => this.pasteFolds.displayGrapheme(grapheme);
    const start = lineStart(this.graphemes, this.cursorIndex);
    const column = this.graphemes
      .slice(start, this.cursorIndex)
      .reduce((width, value) => width + stringWidth(formatChip(value) ?? displayGrapheme(value)), 0);
    if (direction < 0) {
      if (start > 0) {
        this.moveTo(
          indexAtColumn(this.graphemes, lineStart(this.graphemes, start - 1), start - 1, column, formatChip),
          extend,
        );
        return;
      }
    } else {
      const end = lineEnd(this.graphemes, this.cursorIndex);
      if (end < this.graphemes.length) {
        this.moveTo(
          indexAtColumn(this.graphemes, end + 1, lineEnd(this.graphemes, end + 1), column, formatChip),
          extend,
        );
        return;
      }
    }
    this.moveTo(this.cursorIndex, extend);
    if (!extend && !hadSelection) this.navigateHistory(direction);
  }

  private moveWord(direction: -1 | 1, extend = false): void {
    const next =
      direction < 0
        ? previousWordBoundary(this.graphemes, this.cursorIndex)
        : nextWordBoundary(this.graphemes, this.cursorIndex);
    this.moveTo(next, extend);
  }

  private deleteWordBackward(): boolean {
    if (this.deleteSelection()) return true;
    const start = previousWordBoundary(this.graphemes, this.cursorIndex);
    if (start === this.cursorIndex) return false;
    this.selectionAnchor = undefined;
    this.graphemes.splice(start, this.cursorIndex - start);
    this.cursorIndex = start;
    this.changed();
    return true;
  }

  private navigateHistory(direction: -1 | 1): boolean {
    const history = this.options.history;
    if (history === undefined) return false;
    const value = direction < 0 ? history.previous(this.value) : history.next();
    if (value === undefined) return false;
    this.pasteFolds.clear();
    this.graphemes = segmentGraphemes(value);
    this.cursorIndex = this.graphemes.length;
    this.selectionAnchor = undefined;
    this.preferredColumn = undefined;
    this.changed();
    return true;
  }

  private changed(): void {
    this.pasteFolds.prune(this.graphemes);
    this.revision += 1;
    this.preferredColumn = undefined;
    this.layout = undefined;
    if (this.renderSize !== undefined) this.render(this.renderSize);
    this.options.onChange?.(this.value);
  }

  private selectionRange(): readonly [number, number] {
    const anchor = this.selectionAnchor ?? this.cursorIndex;
    return [Math.min(anchor, this.cursorIndex), Math.max(anchor, this.cursorIndex)];
  }

  private deleteSelection(): boolean {
    if (!this.hasSelection) return false;
    const [start, end] = this.selectionRange();
    this.graphemes.splice(start, end - start);
    this.cursorIndex = start;
    this.selectionAnchor = undefined;
    this.preferredColumn = undefined;
    this.changed();
    return true;
  }

  private copy(cut: boolean): void {
    if (!this.hasSelection) return;
    const clipboard = this.requireClipboard();
    const text = this.selectedText;
    const revision = this.revision;
    this.clipboardQueue.enqueue(async () => {
      await clipboard.writeText(text);
      if (cut && this.revision === revision) {
        this.deleteSelection();
        this.options.onInvalidate?.();
      }
    }, this.options.onError);
  }

  private paste(): void {
    const clipboard = this.requireClipboard();
    const revision = this.revision;
    this.clipboardQueue.enqueue(async () => {
      const text = await clipboard.readText();
      if (this.revision !== revision) return;
      this.insertPasted(text);
      this.options.onInvalidate?.();
    }, this.options.onError);
  }

  private requireClipboard(): Clipboard {
    if (this.options.clipboard === undefined) throw new Error("Editor clipboard is not configured");
    return this.options.clipboard;
  }

  private pointerIndex(x: number, y: number): number {
    const layout = this.layout;
    const size = this.renderSize;
    if (layout === undefined || size === undefined) return this.cursorIndex;
    if (y < 0) this.viewportStart = Math.max(0, this.viewportStart - 1);
    else if (y >= size.height)
      this.viewportStart = Math.min(Math.max(0, layout.rows.length - size.height), this.viewportStart + 1);
    const row = clamp(this.viewportStart + clamp(y, 0, size.height - 1), 0, layout.rows.length - 1);
    const target = layout.rows[row];
    return target === undefined ? this.cursorIndex : indexAt(target, x);
  }
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, Math.trunc(value)));
}

function previousWordBoundary(graphemes: readonly string[], cursor: number): number {
  let index = cursor;
  while (index > 0) {
    const previous = graphemes[index - 1];
    if (previous === undefined || wordClass(previous) !== "space") break;
    index -= 1;
  }
  const anchor = index > 0 ? graphemes[index - 1] : undefined;
  if (anchor === undefined) return index;
  const kind = wordClass(anchor);
  while (index > 0) {
    const previous = graphemes[index - 1];
    if (previous === undefined || wordClass(previous) !== kind) break;
    index -= 1;
  }
  return index;
}

function nextWordBoundary(graphemes: readonly string[], cursor: number): number {
  let index = cursor;
  while (index < graphemes.length) {
    const current = graphemes[index];
    if (current === undefined || wordClass(current) !== "space") break;
    index += 1;
  }
  const anchor = graphemes[index];
  if (anchor === undefined) return index;
  const kind = wordClass(anchor);
  while (index < graphemes.length) {
    const current = graphemes[index];
    if (current === undefined || wordClass(current) !== kind) break;
    index += 1;
  }
  return index;
}

function wordClass(value: string): "space" | "word" | "punctuation" {
  if (/^\s+$/u.test(value)) return "space";
  return /^[\p{Letter}\p{Number}\p{Mark}_]+$/u.test(value) ? "word" : "punctuation";
}

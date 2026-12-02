import stringWidth from "string-width";
import type { RenderResult, RenderSize } from "./component.js";
import { FullscreenRenderer, type FullscreenRendererOptions, type TerminalWriter } from "./renderer.js";
import { ScreenBuffer } from "./screen-buffer.js";

/** @experimental */
export const DEC_SYNCHRONIZED_OUTPUT_START = "\x1b[?2026h";

/** @experimental */
export const DEC_SYNCHRONIZED_OUTPUT_END = "\x1b[?2026l";

/** @experimental */
export type TuiRenderMode = "fullscreen" | "inline";

/** @experimental */
export interface InlineRendererOptions {
  /** Hide the terminal cursor when a frame does not declare one. */
  readonly hideCursorByDefault?: boolean;
  /** Wrap live region redraws with DEC 2026 synchronized output sequences. Defaults to true. */
  readonly synchronizedOutput?: boolean;
}

/** @experimental */
export interface CreateTuiRendererOptions extends FullscreenRendererOptions, InlineRendererOptions {
  readonly mode?: TuiRenderMode;
}

/**
 * Native-scrollback terminal renderer that stays on the primary screen buffer.
 * Settled transcript blocks are committed incrementally to stdout above a flicker-free
 * DEC 2026 synchronized live dock at the bottom of the terminal.
 * @experimental
 */
export class InlineRenderer {
  private readonly hideCursorByDefault: boolean;
  private readonly synchronizedOutput: boolean;
  private readonly committedIds = new Set<string>();
  private renderedLines = 0;
  private cursorRow = 0;
  private previousWidth = 0;
  private previousLines: readonly string[] = [];
  private forceRedraw = false;

  constructor(
    private readonly terminal: TerminalWriter,
    options: InlineRendererOptions = {},
  ) {
    this.hideCursorByDefault = options.hideCursorByDefault ?? true;
    this.synchronizedOutput = options.synchronizedOutput ?? true;
  }

  private physicalRowsAboveCursor(width: number): number {
    if (this.cursorRow <= 0) return 0;
    const effectiveWidth = Math.max(1, width);
    let rows = 0;
    for (let index = 0; index < this.cursorRow; index++) {
      const line = this.previousLines[index] ?? "";
      const visualWidth = stringWidth(line);
      rows += Math.max(1, Math.ceil(visualWidth / effectiveWidth));
    }
    return rows;
  }

  get committedBlockCount(): number {
    return this.committedIds.size;
  }

  get liveLineCount(): number {
    return this.renderedLines;
  }

  /**
   * Commit settled lines into the terminal's native scrollback above the live dock.
   * Any currently rendered live dock is cleared first so the next `render()` repaints cleanly beneath them.
   */
  commitLines(lines: readonly string[]): void {
    if (lines.length === 0) return;
    let output = this.synchronizedOutput ? DEC_SYNCHRONIZED_OUTPUT_START : "";
    output += "\x1b[?25l";
    if (this.renderedLines > 0) {
      output += "\r";
      if (this.cursorRow > 0) output += `\x1b[${this.cursorRow}A`;
      output += "\x1b[0J";
      this.renderedLines = 0;
      this.cursorRow = 0;
      this.previousLines = [];
    }
    for (const line of lines) {
      output += `\x1b[2K${line}\x1b[0m\r\n`;
    }
    if (this.synchronizedOutput) output += DEC_SYNCHRONIZED_OUTPUT_END;
    this.terminal.write(output);
  }

  /**
   * Commit a settled block once by stable ID. Returns true if committed, false if already committed.
   */
  commitBlock(id: string, lines: readonly string[]): boolean {
    if (this.committedIds.has(id)) return false;
    this.committedIds.add(id);
    this.commitLines(lines);
    return true;
  }

  /** Clear tracked committed block IDs (for example, after resetting or switching sessions). */
  resetCommitted(): void {
    this.committedIds.clear();
  }

  render(result: RenderResult, size: RenderSize): void {
    const liveHeight = Math.min(size.height, Math.max(1, result.lines.length));
    const next = ScreenBuffer.from(result, { width: size.width, height: liveHeight });
    const lines = next.lines;
    const resized = this.previousWidth !== 0 && this.previousWidth !== size.width;
    const unchanged =
      !resized &&
      !this.forceRedraw &&
      lines.length === this.previousLines.length &&
      lines.every((line, index) => line === this.previousLines[index]) &&
      next.cursor === undefined;
    if (unchanged && this.renderedLines > 0) return;

    let output = this.synchronizedOutput ? DEC_SYNCHRONIZED_OUTPUT_START : "";
    output += "\x1b[?25l";
    if (this.renderedLines > 0) {
      output += "\r";
      const rowsUp = resized ? this.physicalRowsAboveCursor(size.width) : this.cursorRow;
      if (rowsUp > 0) output += `\x1b[${rowsUp}A`;
    }

    for (let row = 0; row < lines.length; row++) {
      const line = lines[row] ?? "";
      output += `\x1b[2K${line}\x1b[0m`;
      if (row < lines.length - 1) output += "\r\n";
    }
    if (this.renderedLines > lines.length || resized) {
      output += "\x1b[0J";
    }

    const lastRow = Math.max(0, lines.length - 1);
    const cursor = next.cursor;
    if (cursor !== undefined) {
      const targetRow = Math.min(lastRow, Math.max(0, cursor.y));
      const rowsUp = lastRow - targetRow;
      if (rowsUp > 0) output += `\x1b[${rowsUp}A`;
      output += "\r";
      if (cursor.x > 0) output += `\x1b[${cursor.x}C`;
      output += cursor.visible === false ? "\x1b[?25l" : "\x1b[?25h";
      this.cursorRow = targetRow;
    } else {
      output += this.hideCursorByDefault ? "\x1b[?25l" : "\x1b[?25h";
      this.cursorRow = lastRow;
    }

    if (this.synchronizedOutput) output += DEC_SYNCHRONIZED_OUTPUT_END;
    this.terminal.write(output);
    this.renderedLines = lines.length;
    this.previousWidth = size.width;
    this.previousLines = lines;
    this.forceRedraw = false;
  }

  invalidate(): void {
    this.forceRedraw = true;
  }

  dispose(options: { readonly clear?: boolean } = {}): void {
    let output = this.synchronizedOutput ? DEC_SYNCHRONIZED_OUTPUT_START : "";
    if (options.clear === true && this.renderedLines > 0) {
      output += "\r";
      if (this.cursorRow > 0) output += `\x1b[${this.cursorRow}A`;
      output += "\x1b[0J";
    } else if (this.renderedLines > 0) {
      const rowsDown = Math.max(0, this.renderedLines - 1 - this.cursorRow);
      if (rowsDown > 0) output += `\x1b[${rowsDown}B`;
      output += "\r\n";
    }
    output += "\x1b[0m\x1b[?25h";
    if (this.synchronizedOutput) output += DEC_SYNCHRONIZED_OUTPUT_END;
    this.renderedLines = 0;
    this.cursorRow = 0;
    this.previousWidth = 0;
    this.previousLines = [];
    this.terminal.write(output);
  }
}

/**
 * Create a fullscreen (alternate-screen) or native-scrollback inline renderer.
 * @experimental
 */
export function createTuiRenderer(
  terminal: TerminalWriter,
  options: CreateTuiRendererOptions = {},
): FullscreenRenderer | InlineRenderer {
  if (options.mode === "inline") {
    return new InlineRenderer(terminal, options);
  }
  return new FullscreenRenderer(terminal, options);
}

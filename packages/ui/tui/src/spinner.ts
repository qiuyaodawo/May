import type { Component, RenderResult, RenderSize } from "./component.js";
import { sanitizeTerminalText, Text } from "./text.js";
import { DEFAULT_DARK_THEME, styleText, type TextStyle } from "./theme.js";

/** @experimental */
export const BRAILLE_SPINNER_FRAMES: readonly string[] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** @experimental */
export const ASCII_SPINNER_FRAMES: readonly string[] = ["-", "\\", "|", "/"];

/** @experimental */
export interface SpinnerOptions {
  readonly label?: string;
  readonly frames?: readonly string[];
  readonly intervalMs?: number;
  readonly style?: TextStyle;
  readonly labelStyle?: TextStyle;
  readonly reducedMotion?: boolean;
  readonly isTTY?: boolean;
  readonly onTick?: () => void;
}

/**
 * Lightweight animated braille spinner that respects reduced motion / non-TTY environments
 * and cleans up timers reliably on stop/dispose.
 * @experimental
 */
export class Spinner implements Component {
  private readonly frames: readonly string[];
  private readonly intervalMs: number;
  private readonly reducedMotion: boolean;
  private readonly isTTY: boolean;
  private readonly style: TextStyle;
  private readonly labelStyle: TextStyle | undefined;
  private readonly onTick: (() => void) | undefined;
  private label: string;
  private frameIndex = 0;
  private running = false;
  private disposed = false;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: SpinnerOptions = {}) {
    this.frames = options.frames !== undefined && options.frames.length > 0 ? options.frames : BRAILLE_SPINNER_FRAMES;
    this.intervalMs = Math.max(16, Math.trunc(options.intervalMs ?? 80));
    this.reducedMotion = options.reducedMotion ?? isReducedMotionEnvironment();
    this.isTTY = options.isTTY ?? process.stdout.isTTY === true;
    this.style = options.style ?? DEFAULT_DARK_THEME.accent;
    this.labelStyle = options.labelStyle;
    this.onTick = options.onTick;
    this.label = options.label ?? "";
  }

  get isRunning(): boolean {
    return this.running;
  }

  get frame(): string {
    if (!this.running) return "●";
    if (this.reducedMotion || !this.isTTY) return "●";
    return this.frames[this.frameIndex % this.frames.length] ?? "⠋";
  }

  setLabel(label: string): void {
    this.label = label;
  }

  start(label?: string): void {
    if (this.disposed) return;
    if (label !== undefined) this.label = label;
    if (this.running) return;
    this.running = true;
    if (this.reducedMotion || !this.isTTY) return;
    this.timer = setInterval(() => {
      this.tick();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.running = false;
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  tick(): void {
    if (this.disposed || !this.running) return;
    this.frameIndex = (this.frameIndex + 1) % this.frames.length;
    this.onTick?.();
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
  }

  render(size: RenderSize): RenderResult {
    const glyph = styleText(this.frame, this.style);
    const safeLabel = sanitizeTerminalText(this.label);
    const text =
      safeLabel === ""
        ? glyph
        : `${glyph} ${this.labelStyle === undefined ? safeLabel : styleText(safeLabel, this.labelStyle)}`;
    return new Text(text, { wrap: false }).render(size);
  }
}

function isReducedMotionEnvironment(): boolean {
  const reduced = process.env.REDUCED_MOTION ?? process.env.MAY_REDUCED_MOTION ?? "";
  if (reduced === "1" || reduced.toLowerCase() === "true") return true;
  return process.env.TERM === "dumb";
}

import type { Component, RenderResult, RenderSize } from "./component.js";
import type { Spinner } from "./spinner.js";
import { sanitizeTerminalText, Text } from "./text.js";
import { DEFAULT_DARK_THEME, styleText, type TuiTheme } from "./theme.js";

/** @experimental */
export interface StatusBarContextUsage {
  readonly usedTokens: number;
  readonly maxTokens: number;
}

/** @experimental */
export interface StatusBarOptions {
  readonly workspace?: string;
  readonly branch?: string;
  readonly mode?: string;
  readonly modeTone?: "accent" | "warning" | "muted";
  readonly status?: string;
  readonly spinner?: Spinner;
  readonly running?: boolean;
  readonly contextUsage?: StatusBarContextUsage;
  readonly estimatedCostUsd?: number;
  readonly hints?: string;
  readonly meterWidth?: number;
  readonly theme?: TuiTheme;
}

/**
 * Format a compact terminal token usage progress meter such as `[████░░] 42%`.
 * @experimental
 */
export function formatContextMeter(
  usage: StatusBarContextUsage,
  width = 6,
): {
  readonly text: string;
  readonly percent: number;
} {
  const safeWidth = Math.max(4, Math.trunc(width));
  const ratio = usage.maxTokens > 0 ? Math.max(0, Math.min(1, usage.usedTokens / usage.maxTokens)) : 0;
  const percent = Math.round(ratio * 100);
  const filled = Math.round(ratio * safeWidth);
  const bar = `${"█".repeat(filled)}${"░".repeat(safeWidth - filled)}`;
  return { text: `[${bar}] ${percent}%`, percent };
}

/**
 * Format an optional estimated USD spend for display in the status footer bar.
 * @experimental
 */
export function formatUsdCost(costUsd: number): string {
  if (!Number.isFinite(costUsd) || costUsd < 0) return "$0.00";
  if (costUsd > 0 && costUsd < 0.01) return `$${costUsd.toFixed(4)}`;
  return `$${costUsd.toFixed(2)}`;
}

/**
 * Compact single-line status footer bar showing workspace/branch, mode badge,
 * running spinner, context usage meter, estimated USD cost, and hints.
 * @experimental
 */
export class StatusBar implements Component {
  constructor(private readonly options: StatusBarOptions = {}) {}

  render(size: RenderSize): RenderResult {
    const theme = this.options.theme ?? DEFAULT_DARK_THEME;
    const segments: string[] = [];

    const branch = this.options.branch?.trim() ?? "";
    const workspace = this.options.workspace?.trim() ?? "";
    if (branch !== "") {
      segments.push(styleText(sanitizeTerminalText(branch), theme.accent));
    } else if (workspace !== "") {
      segments.push(styleText(sanitizeTerminalText(workspace), theme.muted));
    }

    const mode = this.options.mode?.trim() ?? "";
    if (mode !== "") {
      const modeStyle =
        this.options.modeTone === "warning"
          ? theme.warning
          : this.options.modeTone === "muted"
            ? theme.muted
            : theme.accent;
      segments.push(styleText(sanitizeTerminalText(mode), modeStyle));
    }

    const status = sanitizeTerminalText(this.options.status ?? "Ready");
    const statusStyle = /^error/iu.test(status)
      ? theme.error
      : this.options.running === true || /running|cancell|delegat/iu.test(status)
        ? theme.warning
        : theme.success;
    const indicator =
      this.options.spinner !== undefined && (this.options.running === true || this.options.spinner.isRunning)
        ? this.options.spinner.frame
        : "●";
    segments.push(`${styleText(indicator, statusStyle)} ${styleText(status, statusStyle)}`);

    if (this.options.contextUsage !== undefined && this.options.contextUsage.maxTokens > 0) {
      const meter = formatContextMeter(this.options.contextUsage, this.options.meterWidth ?? 6);
      const meterStyle = meter.percent >= 90 ? theme.error : meter.percent >= 75 ? theme.warning : theme.muted;
      segments.push(styleText(meter.text, meterStyle));
    }

    if (this.options.estimatedCostUsd !== undefined && Number.isFinite(this.options.estimatedCostUsd)) {
      segments.push(styleText(formatUsdCost(this.options.estimatedCostUsd), theme.muted));
    }

    if (this.options.hints !== undefined && this.options.hints !== "") {
      segments.push(this.options.hints);
    }

    return new Text(segments.join("  "), { wrap: false }).render(size);
  }
}

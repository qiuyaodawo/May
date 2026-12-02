import {
  StatusBar,
  Text,
  sanitizeTerminalText,
  styleText,
  type Component,
  type RenderResult,
  type RenderSize,
  type Spinner,
  type StatusBarContextUsage,
  type TuiTheme,
} from "@sortedyuan/tui";

export class HeaderView implements Component {
  constructor(
    private readonly workspace: string,
    private readonly model: string,
    private readonly theme: TuiTheme,
  ) {}

  render(size: RenderSize): RenderResult {
    const title =
      `${styleText("◆", this.theme.accent)} ` +
      `${styleText("MaybeCode", this.theme.accent)}  ` +
      styleText(sanitizeTerminalText(this.model), this.theme.muted);
    const workspace =
      `${styleText("workspace", this.theme.dim)}  ` + styleText(sanitizeTerminalText(this.workspace), this.theme.muted);
    const divider = styleText("─".repeat(size.width), this.theme.border);
    return new Text(`${title}\n${workspace}\n${divider}`, { wrap: false }).render(size);
  }
}

export interface FooterViewState {
  readonly yolo: boolean;
  readonly status: string;
  readonly focus: string | undefined;
  readonly details: "all" | "off" | "custom";
  readonly reasoning: boolean;
  readonly theme: TuiTheme;
  readonly replyHint: string;
  readonly detailsHint: string;
  readonly thinkingHint: string;
  readonly gitLabel: string;
  readonly spinner?: Spinner;
  readonly running?: boolean;
  readonly contextUsage?: StatusBarContextUsage;
  readonly estimatedCostUsd?: number;
}

export class FooterView implements Component {
  constructor(private readonly state: FooterViewState) {}

  render(size: RenderSize): RenderResult {
    const { theme } = this.state;
    const hints =
      `${styleText(this.state.focus ?? "none", theme.muted)}  ` +
      `${styleText(this.state.replyHint, theme.dim)} reply  ` +
      (this.state.focus === "transcript"
        ? `${styleText("J/K", theme.dim)} tools  ` +
          `${styleText("Enter", theme.dim)} toggle  ` +
          `${styleText("↑/↓", theme.dim)} scroll  ` +
          `${styleText("Tab", theme.dim)} editor`
        : `${styleText(this.state.detailsHint, theme.dim)} details:${this.state.details}  ` +
          `${styleText(this.state.thinkingHint, theme.dim)} thinking:${this.state.reasoning ? "on" : "off"}  ` +
          `${styleText("Ctrl+C", theme.dim)} copy/cancel`);

    return new StatusBar({
      ...(this.state.gitLabel ? { branch: this.state.gitLabel } : {}),
      ...(this.state.yolo ? { mode: "YOLO · Auto-approve", modeTone: "warning" } : {}),
      status: this.state.status,
      ...(this.state.spinner === undefined ? {} : { spinner: this.state.spinner }),
      ...(this.state.running === undefined ? {} : { running: this.state.running }),
      ...(this.state.contextUsage === undefined ? {} : { contextUsage: this.state.contextUsage }),
      ...(this.state.estimatedCostUsd === undefined ? {} : { estimatedCostUsd: this.state.estimatedCostUsd }),
      hints,
      theme,
    }).render(size);
  }
}

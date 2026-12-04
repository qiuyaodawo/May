import type { KeyBindingDefinition } from "../keybindings/index.js";
import type { TerminalImages } from "../images.js";
import type { TuiTheme } from "../theme.js";
import type { ToolRendererRegistry } from "./tool-renderers.js";

/** @experimental */
export interface TranscriptViewOptions {
  readonly keybindings?: readonly KeyBindingDefinition[];
  readonly images?: TerminalImages;
  readonly showReasoning?: boolean;
  readonly showToolDetails?: boolean;
  readonly streamingMarkdown?: boolean;
  readonly groupExplorationTools?: boolean;
  readonly explorationTools?: ReadonlySet<string>;
  readonly selected?: boolean;
  readonly maximumToolOutputCharacters?: number;
  readonly theme?: TuiTheme;
  readonly toolRenderers?: ToolRendererRegistry;
  /** Label shown above assistant messages. Defaults to "May". */
  readonly assistantLabel?: string;
  /** Label shown above user messages. Defaults to "You". */
  readonly userLabel?: string;
  readonly emptyMessage?: string;
  readonly selectedToolDetailsHint?: string;
  readonly toolDetailsHint?: string;
}

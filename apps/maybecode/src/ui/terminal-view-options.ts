import type { Clipboard, ComposerAttachment, EditorHistory, TerminalImages, TuiTheme } from "@sortedyuan/tui";
import type { TranscriptStore } from "@sortedyuan/tui/transcript";
import type { ToolRendererRegistry } from "@sortedyuan/tui/tool-renderers";
import type { MaybeCodeKeymapOptions } from "../keymap.js";
import type { MaybeCodeSlashCommandSuggestion } from "../slash-commands.js";
import type { MaybeCodeUiActionRegistry } from "./actions.js";

export interface MaybeCodeTerminalViewOptions {
  readonly isRunning?: () => boolean;
  readonly permissionMode?: () => import("../policy.js").MaybeCodePermissionMode;
  readonly clipboard?: Clipboard;
  readonly keymap?: MaybeCodeKeymapOptions;
  readonly images?: TerminalImages;
  readonly store: TranscriptStore;
  readonly workspace: string;
  readonly mentionFiles?: readonly string[];
  readonly model?: string;
  readonly theme?: TuiTheme;
  readonly toolRenderers?: ToolRendererRegistry;
  readonly uiActions?: MaybeCodeUiActionRegistry;
  readonly inputHistory?: EditorHistory;
  readonly recordInput?: (value: string) => boolean;
  readonly suggestions?: (input: string) => Promise<readonly MaybeCodeSlashCommandSuggestion[]>;
  readonly onSubmit: (
    value: string,
    accepted?: () => void,
    attachments?: readonly ComposerAttachment[],
  ) => void | Promise<void>;
  readonly onAttachmentsChange?: (attachments: readonly ComposerAttachment[]) => void;
  readonly onCancel?: () => void;
  readonly onInvalidate?: () => void;
}

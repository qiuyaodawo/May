import {
  Column,
  ComposerAttachmentBar,
  detectComposerShellMode,
  Panel,
  type Component,
  type ComposerAttachment,
  type Editor,
  type FocusManager,
  type PointerEvent,
  type RenderResult,
  type RenderSize,
  type ScrollView,
  type TuiTheme,
} from "@sortedyuan/tui";
import type { TranscriptView } from "@sortedyuan/tui/transcript";
import { FooterView, HeaderView, type FooterViewState } from "./terminal-chrome.js";

interface TerminalLayoutOptions {
  readonly editor: Editor;
  readonly focus: FocusManager;
  readonly transcript: ScrollView;
  readonly transcriptView: TranscriptView;
  readonly theme: () => TuiTheme;
  readonly resetInput: () => void;
}

interface TerminalLayoutState {
  readonly workspace: string;
  readonly model: string;
  readonly attachments: readonly ComposerAttachment[];
  readonly suggestions: { readonly component: Component; readonly title: string; readonly height: number } | undefined;
  readonly footer: FooterViewState;
}

export class TerminalLayout {
  private readonly column = new Column([]);
  private editorSize: RenderSize = { width: 1, height: 1 };

  constructor(private readonly options: TerminalLayoutOptions) {}

  private readonly editorRegion: Component = {
    render: (size) => {
      this.editorSize = size;
      const { editor, focus } = this.options;
      const theme = this.options.theme();
      const shellMode = detectComposerShellMode(editor.value);
      const shellTitle =
        shellMode === "shell" ? "! Shell" : shellMode === "shell-no-context" ? "!! Shell (no context)" : undefined;
      return new Panel(editor, {
        ...(shellTitle === undefined ? {} : { title: shellTitle, titleStyle: theme.warning }),
        borderStyle:
          shellMode !== "none" ? theme.warning : focus.focusedId === "editor" ? theme.borderAccent : theme.border,
      }).render(size);
    },
    handlePointer: (event) => {
      if (event.type === "down") {
        if (event.button !== 0) return false;
        if (event.x < 1 || event.x >= this.editorSize.width - 1 || event.y < 1 || event.y >= this.editorSize.height - 1)
          return false;
        this.options.resetInput();
        this.options.focus.focus("editor");
        this.options.transcriptView.clearSelection();
      }
      return this.options.editor.handlePointer({ ...event, x: event.x - 1, y: event.y - 1 });
    },
  };

  private readonly transcriptRegion: Component = {
    render: (size) => this.options.transcript.render(size),
    handlePointer: (event) => {
      if (event.type === "down") {
        if (event.button !== 0) return false;
        this.options.resetInput();
        this.options.editor.clearSelection();
      }
      return this.options.transcript.handlePointer(event);
    },
  };

  render(size: RenderSize, state: TerminalLayoutState): RenderResult {
    const { workspace, model, attachments, suggestions, footer } = state;
    const { theme } = footer;
    this.column.setItems([
      { height: 3, component: new HeaderView(workspace, model, theme) },
      { flex: 1, minHeight: 1, component: this.transcriptRegion },
      ...(suggestions === undefined
        ? []
        : [
            {
              height: suggestions.height,
              component: new Panel(suggestions.component, {
                title: suggestions.title,
                borderStyle: theme.border,
                titleStyle: theme.accent,
              }),
            },
          ]),
      ...(attachments.length === 0
        ? []
        : [{ height: 1, component: new ComposerAttachmentBar(attachments, { theme }) }]),
      { height: 4, component: this.editorRegion },
      { height: 1, component: new FooterView(footer) },
    ]);
    return this.column.render(size);
  }

  handlePointer(event: PointerEvent): boolean {
    return this.column.handlePointer(event);
  }
}

import type { KeyStroke, Keymap } from "@sortedyuan/tui/keybindings";
import { omitUndefined } from "@sortedyuan/may/core";
import type { ApprovalDecision, ApprovalRequest } from "@sortedyuan/may/permissions";
import {
  FocusManager,
  ScrollView,
  Spinner,
  sanitizeTerminalText,
  type ComposerAttachment,
  type InteractiveComponent,
  type RenderResult,
  type RenderSize,
  type StatusBarContextUsage,
  type TuiTheme,
  type PointerEvent,
  type Editor,
  type EditorOptions,
  workspaceGitLabel,
  type SessionForkSelection,
} from "@sortedyuan/tui";
import type { UiForkPoint, UiWorkspaceDiff, UiWorkspaceGit } from "@sortedyuan/ui-client";
import { TranscriptView } from "@sortedyuan/tui/transcript";
import type { SessionSummary } from "@sortedyuan/may/session";
import type { MaybeCodeModelProfile, MaybeCodeReasoningEffortState } from "../controller.js";
import { createMaybeCodeKeymap, MAYBECODE_EDITOR_KEYBINDINGS } from "../keymap.js";
import { MAYBECODE_DARK_THEME, MAYBECODE_LIGHT_THEME } from "./theme.js";
import { TerminalActions } from "./terminal-actions.js";
import { TerminalDialogs } from "./terminal-dialogs.js";
import { TerminalLayout } from "./terminal-layout.js";
import { TerminalComposer } from "./terminal-composer.js";
import type { MaybeCodeTerminalViewOptions } from "./terminal-view-options.js";
import type { ModelDialogAction, SessionDialogAction } from "./dialog-actions.js";

export type { ModelDialogAction, SessionDialogAction } from "./dialog-actions.js";
export type { MaybeCodeTerminalViewOptions } from "./terminal-view-options.js";

/** Retained MaybeCode view used by the default terminal frontend. */
export class MaybeCodeTerminalView implements InteractiveComponent {
  private readonly focus = new FocusManager();
  private readonly keymap: Keymap;
  private readonly darkTheme: TuiTheme;
  private readonly lightTheme: TuiTheme = MAYBECODE_LIGHT_THEME;
  private theme: TuiTheme;
  private readonly transcriptView: TranscriptView;
  private readonly transcript: ScrollView;
  private readonly actions: TerminalActions;
  private readonly editor: Editor;
  private readonly composer: TerminalComposer;
  private readonly spinner: Spinner;
  private status = "Ready";
  private statusBeforeShortcut: string | undefined;
  private model: string;
  private workspace: string;
  private gitLabel = "";
  private contextUsage: StatusBarContextUsage | undefined;
  private estimatedCostUsd: number | undefined;
  private readonly unsubscribe: () => void;
  private readonly dialogs: TerminalDialogs;
  private disposed = false;
  private readonly layout: TerminalLayout;
  private readonly baseView: InteractiveComponent = {
    render: (size) => this.renderBase(size),
    handleKey: (stroke) => this.handleBaseKey(stroke),
    handlePointer: (event) => this.layout.handlePointer(event),
  };

  constructor(private readonly options: MaybeCodeTerminalViewOptions) {
    this.keymap = createMaybeCodeKeymap(options.keymap);
    this.darkTheme = options.theme ?? MAYBECODE_DARK_THEME;
    this.theme = this.darkTheme;
    this.model = options.model ?? "model: unknown";
    this.workspace = options.workspace;
    this.spinner = new Spinner({
      style: this.theme.warning,
      onTick: () => this.options.onInvalidate?.(),
    });
    this.transcriptView = new TranscriptView(options.store, {
      ...(options.images ? { images: options.images } : {}),
      theme: this.theme,
      streamingMarkdown: true,
      assistantLabel: "MaybeCode",
      selectedToolDetailsHint: "Enter details",
      toolDetailsHint: `${this.shortcutHint("app.tools.toggle")} all`,
      ...omitUndefined({ toolRenderers: options.toolRenderers }),
    });
    this.transcript = new ScrollView(this.transcriptView, {
      followEnd: true,
      onInvalidate: () => options.onInvalidate?.(),
    });
    this.actions = new TerminalActions({
      transcript: this.transcript,
      view: this.transcriptView,
      clipboard: options.clipboard,
      registry: options.uiActions,
      setStatus: (status) => this.setStatus(status),
      setTheme: (args) => this.applyThemeCommand(args),
    });
    this.composer = new TerminalComposer(options, {
      theme: () => this.theme,
      editorOptions: () => this.editorOptions(),
      setStatus: (status) => this.setStatus(status),
      uiActions: this.actions.registry,
      transcript: this.transcript,
    });
    this.editor = this.composer.editor;
    this.layout = new TerminalLayout({
      editor: this.editor,
      focus: this.focus,
      transcript: this.transcript,
      transcriptView: this.transcriptView,
      theme: () => this.theme,
      resetInput: () => this.resetInputContext(),
    });
    this.focus.register("transcript", this.transcript);
    this.focus.register("editor", this.editor);
    this.focus.focus("editor");
    this.dialogs = new TerminalDialogs({
      base: this.baseView,
      changed: (open) => {
        this.resetInputContext();
        this.transcript.clearPointerSelection();
        this.editor.setFocused(!open && this.focus.focusedId === "editor");
        options.onInvalidate?.();
      },
      theme: () => this.theme,
      editor: () => this.editorOptions(),
      keymap: options.keymap,
      invalidate: () => options.onInvalidate?.(),
    });
    this.unsubscribe = options.store.subscribe(() => options.onInvalidate?.());
  }

  get currentTheme(): TuiTheme {
    return this.theme;
  }

  get attachments(): readonly ComposerAttachment[] {
    return this.composer.attachments;
  }

  addImageAttachment(filePath: string): ComposerAttachment {
    return this.composer.addImageAttachment(filePath);
  }

  removeAttachment(id: string): boolean {
    return this.composer.removeAttachment(id);
  }

  clearAttachments(): readonly ComposerAttachment[] {
    return this.composer.clearAttachments();
  }

  setContextUsage(usage: StatusBarContextUsage | undefined): void {
    if (this.disposed) return;
    this.contextUsage = usage;
    this.options.onInvalidate?.();
  }

  setEstimatedCostUsd(costUsd: number | undefined): void {
    if (this.disposed) return;
    this.estimatedCostUsd = costUsd;
    this.options.onInvalidate?.();
  }

  render(size: RenderSize): RenderResult {
    return this.dialogs.dialog?.render(size) ?? this.renderBase(size);
  }

  handleKey(stroke: KeyStroke): boolean {
    const dialog = this.dialogs.dialog;
    if (dialog !== undefined) {
      const handled = dialog.handleKey(stroke);
      if (handled) return true;
      const shortcut = this.keymap.resolve(stroke, ["dialog"]);
      if (shortcut.type === "action" && shortcut.action === "app.interrupt") {
        this.composer.cancel();
        return true;
      }
      return false;
    }
    return this.handleBaseKey(stroke);
  }

  handlePointer(event: PointerEvent): boolean {
    return this.dialogs.dialog?.handlePointer(event) ?? this.layout.handlePointer(event);
  }

  async waitForPendingClipboard(): Promise<void> {
    await this.actions.waitForClipboard();
    await this.editor.waitForPendingClipboard();
  }

  private editorOptions(): Pick<EditorOptions, "clipboard" | "onInvalidate" | "onError" | "keybindings"> {
    return {
      keybindings: MAYBECODE_EDITOR_KEYBINDINGS,
      ...omitUndefined({ clipboard: this.options.clipboard }),
      onInvalidate: () => this.options.onInvalidate?.(),
      onError: (error) => this.setStatus(`Error: ${error instanceof Error ? error.message : String(error)}`),
    };
  }

  private shortcutHint(action: string): string {
    return (
      this.keymap
        .keysForAction(action)[0]
        ?.split(" ")
        .map((key) =>
          key
            .split("+")
            .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
            .join("+"),
        )
        .join(" ") ?? ""
    );
  }

  private resetInputContext(): void {
    this.keymap.reset();
    this.editor.resetKeybindings();
    this.clearShortcutHint();
  }

  private clearShortcutHint(): void {
    if (this.statusBeforeShortcut !== undefined && this.status.startsWith("Shortcut: ")) {
      this.status = this.statusBeforeShortcut;
      this.options.onInvalidate?.();
    }
    this.statusBeforeShortcut = undefined;
  }

  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision | undefined> {
    return this.dialogs.approval(request);
  }

  requestMcpInput(prompt: string, signal: AbortSignal): Promise<string | undefined> {
    return this.dialogs.mcpInput(prompt, signal);
  }

  dismissApproval(requestId: string): boolean {
    return this.dialogs.dismissApproval(requestId);
  }

  requestSessionAction(
    sessions: readonly SessionSummary[],
    currentSessionId: string,
  ): Promise<SessionDialogAction | undefined> {
    return this.dialogs.sessions(sessions, currentSessionId);
  }

  requestModelAction(
    models: readonly MaybeCodeModelProfile[],
    currentProfile: string | undefined,
  ): Promise<ModelDialogAction | undefined> {
    return this.dialogs.models(models, currentProfile);
  }

  requestReasoningEffortSelection(state: MaybeCodeReasoningEffortState): Promise<string | undefined> {
    return this.dialogs.reasoningEffort(state);
  }

  setStatus(status: string): void {
    if (this.disposed) return;
    this.status = sanitizeTerminalText(status);
    if (
      (!/^error\b/iu.test(this.status) && /running|cancell|delegat/iu.test(this.status)) ||
      this.options.isRunning?.() === true
    ) {
      this.spinner.start();
    } else {
      this.spinner.stop();
    }
    this.options.onInvalidate?.();
  }

  setWorkspaceGit(workspace: UiWorkspaceGit): void {
    if (this.disposed) return;
    this.workspace = sanitizeTerminalText(workspace.path);
    this.gitLabel = workspaceGitLabel(workspace);
    this.options.onInvalidate?.();
  }

  requestForkSelection(
    points: readonly UiForkPoint[],
    currentSessionId: string,
  ): Promise<SessionForkSelection | undefined> {
    return this.dialogs.fork(points, currentSessionId);
  }

  requestChanges(
    diff: UiWorkspaceDiff,
    operations: {
      readonly onRestore?: (path: string) => Promise<UiWorkspaceDiff>;
      readonly onApply?: (previewId: string) => Promise<void>;
    } = {},
  ): Promise<void> {
    return this.dialogs.changes(diff, operations);
  }

  setModel(model: string): void {
    this.model = sanitizeTerminalText(model);
    this.options.onInvalidate?.();
  }

  get displayCommands(): readonly {
    readonly command: string;
    readonly description: string;
  }[] {
    return this.actions.registry.listCommands();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.spinner.dispose();
    this.unsubscribe();
    this.transcript.dispose();
    this.composer.dispose();
    this.dialogs.dispose();
    this.focus.clear();
  }

  private renderBase(size: RenderSize): RenderResult {
    const isActiveRun =
      (!/^error\b/iu.test(this.status) && /running|cancell|delegat/iu.test(this.status)) ||
      this.options.isRunning?.() === true;
    return this.layout.render(size, {
      workspace: this.workspace,
      model: this.model,
      attachments: this.composer.attachments,
      suggestions: this.composer.suggestionRegion,
      footer: {
        yolo: this.options.permissionMode?.() === "yolo",
        status: this.status,
        focus: this.focus.focusedId,
        details: this.transcriptView.toolDetailsMode,
        reasoning: this.transcriptView.showReasoning,
        theme: this.theme,
        replyHint: this.shortcutHint("app.reply.start"),
        detailsHint: this.shortcutHint("app.tools.toggle"),
        thinkingHint: this.shortcutHint("app.thinking.toggle"),
        gitLabel: this.gitLabel,
        spinner: this.spinner,
        running: isActiveRun,
        ...omitUndefined({ contextUsage: this.contextUsage, estimatedCostUsd: this.estimatedCostUsd }),
      },
    });
  }

  private handleBaseKey(stroke: KeyStroke): boolean {
    if (stroke.key === "wheelup" || stroke.key === "wheeldown") {
      this.resetInputContext();
      this.transcript.scrollBy(stroke.key === "wheelup" ? -3 : 3);
      return true;
    }
    if (
      this.focus.focusedId === "editor" &&
      this.editor.hasSelection &&
      stroke.ctrl &&
      stroke.key === "c" &&
      this.editor.handleKey(stroke)
    ) {
      this.keymap.reset();
      this.clearShortcutHint();
      return true;
    }
    const shortcut = this.keymap.resolve(
      stroke,
      this.transcriptView.hasSelection ? ["global", "transcript.selection"] : ["global"],
    );
    if (shortcut.type === "pending") {
      this.statusBeforeShortcut ??= this.status;
      this.status = `Shortcut: ${shortcut.completions.join(" / ")}`;
      this.options.onInvalidate?.();
      return true;
    }
    this.clearShortcutHint();
    if (shortcut.type === "action") {
      if (shortcut.action === "app.selection.copy") {
        this.actions.copySelection();
        return true;
      }
      if (shortcut.action === "app.interrupt") {
        this.composer.cancel();
        return true;
      }
      if (shortcut.action === "app.focus.next" || shortcut.action === "app.focus.previous") {
        if (!(stroke.key === "tab" && this.composer.hasSuggestions && !stroke.shift)) {
          this.resetInputContext();
          this.transcript.clearPointerSelection();
          this.editor.clearSelection();
          const changed =
            shortcut.action === "app.focus.previous" ? this.focus.focusPrevious() : this.focus.focusNext();
          if (this.focus.focusedId === "transcript") this.actions.ensureSelectedToolVisible();
          return changed;
        }
      }
      if (shortcut.action === "app.reply.start") {
        this.actions.revealReply();
        return true;
      }
      if (shortcut.action === "app.tools.toggle") {
        this.actions.execute("tools.toggle");
        return true;
      }
      if (shortcut.action === "app.thinking.toggle") {
        this.actions.execute("thinking.toggle");
        return true;
      }
    }
    if (this.focus.focusedId === "editor") {
      const handled = this.composer.handleKey(stroke);
      if (handled !== undefined) return handled;
    }
    const transcriptInteraction =
      stroke.key === "j" ||
      stroke.key === "k" ||
      stroke.key === "enter" ||
      stroke.key === "space" ||
      stroke.text === " ";
    const togglesSelectedTool =
      this.focus.focusedId === "transcript" &&
      (stroke.key === "enter" || stroke.key === "space" || stroke.text === " ");
    if (togglesSelectedTool) this.actions.preserveSelectedToolPosition();
    const handled = this.focus.dispatch(stroke);
    if (handled && this.focus.focusedId === "editor") this.transcript.clearPointerSelection();
    if (handled && this.focus.focusedId === "transcript" && transcriptInteraction) {
      this.actions.ensureSelectedToolVisible();
      if (stroke.key === "enter" || stroke.key === "space" || stroke.text === " ") {
        this.status = "Selected tool details toggled";
      }
    }
    return handled;
  }

  private applyThemeCommand(args: readonly string[] = []): string {
    const target = (args[0] ?? "").trim().toLowerCase();
    if (args.length > 1 || (target !== "" && target !== "dark" && target !== "light")) {
      return "Usage: /theme [dark|light]";
    }
    const nextMode = target === "" ? (this.theme === this.lightTheme ? "dark" : "light") : target;
    this.theme = nextMode === "light" ? this.lightTheme : this.darkTheme;
    this.transcriptView.setTheme(this.theme);
    this.composer.updateTheme();
    this.options.onInvalidate?.();
    return `Theme: ${nextMode}`;
  }
}

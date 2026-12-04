import type { ApprovalDecision, ApprovalRequest } from "@sortedyuan/may/permissions";
import type { SessionSummary } from "@sortedyuan/may/session";
import {
  SessionForkPicker,
  WorkspaceDiffViewer,
  sanitizeTerminalText,
  type DialogOptions,
  type EditorOptions,
  type InteractiveComponent,
  type SessionForkSelection,
  type TuiTheme,
} from "@sortedyuan/tui";
import type { UiForkPoint, UiWorkspaceDiff } from "@sortedyuan/ui-client";
import type { MaybeCodeModelProfile, MaybeCodeReasoningEffortState } from "../controller.js";
import type { MaybeCodeKeymapOptions } from "../keymap.js";
import type { ModelDialogAction, SessionDialogAction } from "./dialog-actions.js";
import { ModalDialogHost } from "./modal-dialog-host.js";
import { SessionPrompt } from "./session-prompt.js";
import { ApprovalPrompt, EffortPrompt, McpInputPrompt, ModelPrompt } from "./terminal-prompts.js";

interface TerminalDialogOptions {
  readonly base: InteractiveComponent;
  readonly changed: (open: boolean) => void;
  readonly theme: () => TuiTheme;
  readonly editor: () => Pick<EditorOptions, "clipboard" | "onInvalidate" | "onError" | "keybindings">;
  readonly keymap: MaybeCodeKeymapOptions | undefined;
  readonly invalidate: () => void;
}

export class TerminalDialogs {
  private readonly host: ModalDialogHost;

  constructor(private readonly options: TerminalDialogOptions) {
    this.host = new ModalDialogHost(options.base, options.changed);
  }

  get dialog() {
    return this.host.dialog;
  }

  approval(request: ApprovalRequest): Promise<ApprovalDecision | undefined> {
    return this.host.request<ApprovalDecision>(
      this.frame(
        `Approval: ${sanitizeTerminalText(request.tool.name)}`,
        72,
        request.grantKey === undefined ? 10 : 11,
        true,
      ),
      (finish) => new ApprovalPrompt(request, this.options.theme(), finish, this.options.keymap),
      { id: request.id, priority: 1 },
    );
  }

  mcpInput(prompt: string, signal: AbortSignal): Promise<string | undefined> {
    return this.host.request<string>(
      this.frame("MCP user interaction — untrusted server", 92, 24, true),
      (finish) => new McpInputPrompt(prompt, finish, this.options.editor(), this.options.keymap),
      { signal },
    );
  }

  dismissApproval(requestId: string): boolean {
    return this.host.dismiss(requestId);
  }

  sessions(sessions: readonly SessionSummary[], currentSessionId: string): Promise<SessionDialogAction | undefined> {
    return this.host.request<SessionDialogAction>(
      this.frame("Sessions", 92, 18),
      (finish) =>
        new SessionPrompt(
          sessions,
          currentSessionId,
          this.options.theme(),
          finish,
          this.options.editor(),
          this.options.keymap,
        ),
    );
  }

  models(
    models: readonly MaybeCodeModelProfile[],
    currentProfile: string | undefined,
  ): Promise<ModelDialogAction | undefined> {
    return this.host.request<ModelDialogAction>(
      this.frame("Models", 82, 16),
      (finish) => new ModelPrompt(models, currentProfile, this.options.theme(), finish, this.options.keymap),
    );
  }

  reasoningEffort(state: MaybeCodeReasoningEffortState): Promise<string | undefined> {
    if (state.status !== "known") return Promise.resolve(undefined);
    return this.host.request<string>(
      this.frame("Reasoning effort", 62, Math.min(16, state.efforts.length + 7)),
      (finish) => new EffortPrompt(state, this.options.theme(), finish, this.options.keymap),
    );
  }

  fork(points: readonly UiForkPoint[], currentSessionId: string): Promise<SessionForkSelection | undefined> {
    return this.host.request<SessionForkSelection>(
      this.frame("Session 分支", 100, 25),
      (finish) => new SessionForkPicker(points, { currentSessionId, theme: this.options.theme(), onComplete: finish }),
    );
  }

  async changes(
    diff: UiWorkspaceDiff,
    operations: {
      readonly onRestore?: (path: string) => Promise<UiWorkspaceDiff>;
      readonly onApply?: (previewId: string) => Promise<void>;
    },
  ): Promise<void> {
    await this.host.request<void>(
      this.frame("文件变化", 110, 30),
      (finish) =>
        new WorkspaceDiffViewer(diff, {
          theme: this.options.theme(),
          onClose: () => finish(),
          ...operations,
          onInvalidate: this.options.invalidate,
        }),
    );
  }

  dispose(): void {
    this.host.dispose();
  }

  private frame(title: string, width: number, height: number, warning = false): () => DialogOptions {
    return () => {
      const theme = this.options.theme();
      return {
        title,
        width,
        height,
        borderStyle: warning ? theme.warning : theme.borderAccent,
        titleStyle: warning ? theme.warning : theme.accent,
      };
    };
  }
}

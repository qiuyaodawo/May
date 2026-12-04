import type { Clipboard, ScrollView } from "@sortedyuan/tui";
import type { TranscriptView } from "@sortedyuan/tui/transcript";
import { MaybeCodeUiActionRegistry } from "./actions.js";

interface TerminalActionOptions {
  readonly transcript: ScrollView;
  readonly view: TranscriptView;
  readonly clipboard: Clipboard | undefined;
  readonly registry: MaybeCodeUiActionRegistry | undefined;
  readonly setStatus: (status: string) => void;
  readonly setTheme: (args?: readonly string[]) => string;
}

export class TerminalActions {
  readonly registry: MaybeCodeUiActionRegistry;
  private clipboardWrite: Promise<void> = Promise.resolve();

  constructor(private readonly options: TerminalActionOptions) {
    this.registry =
      options.registry ??
      new MaybeCodeUiActionRegistry()
        .register({
          id: "tools.toggle",
          command: "/details",
          description: "Toggle all tool execution details",
          run: () => {
            this.preserveSelectedToolPosition();
            return `Tool details ${options.view.toggleToolDetails() ? "shown" : "hidden"}`;
          },
        })
        .register({
          id: "thinking.toggle",
          command: "/thinking",
          description: "Toggle reasoning block visibility",
          run: () => {
            this.preserveSelectedToolPosition();
            return `Thinking ${options.view.toggleReasoning() ? "shown" : "hidden"}`;
          },
        })
        .register({
          id: "theme.toggle",
          command: "/theme",
          description: "Switch display theme (/theme [dark|light])",
          acceptsArguments: true,
          run: (args) => options.setTheme(args),
        });
  }

  waitForClipboard(): Promise<void> {
    return this.clipboardWrite;
  }

  copySelection(): void {
    const { clipboard, view, setStatus } = this.options;
    if (clipboard === undefined) {
      setStatus("Error: Clipboard is unavailable");
      return;
    }
    this.clipboardWrite = clipboard.writeText(view.selectedText).then(
      () => setStatus("Copied"),
      (error: unknown) => setStatus(`Error: ${error instanceof Error ? error.message : String(error)}`),
    );
  }

  revealReply(): void {
    const { view, transcript, setStatus } = this.options;
    if (view.revealLatestReply()) {
      transcript.scrollToAnchor(() => view.latestReplyAnchor);
      setStatus("Reply start");
    } else setStatus("No final reply yet");
  }

  ensureSelectedToolVisible(): void {
    const anchor = this.options.view.selectedToolAnchor;
    if (anchor !== undefined) this.options.transcript.ensureVisible(anchor, 2);
  }

  preserveSelectedToolPosition(): void {
    const { view, transcript } = this.options;
    const anchor = view.selectedToolAnchor;
    if (anchor === undefined) transcript.detachFromEnd();
    else transcript.preserveAnchor(anchor, () => view.selectedToolAnchor);
  }

  execute(id: string): void {
    const status = this.registry.execute(id);
    if (status !== undefined) this.options.setStatus(status);
  }
}

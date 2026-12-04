import {
  ComposerAttachmentManager,
  Editor,
  EditorHistory,
  SelectList,
  type ComposerAttachment,
  type EditorOptions,
  type ScrollView,
  type TuiTheme,
} from "@sortedyuan/tui";
import type { KeyStroke } from "@sortedyuan/tui/keybindings";
import type { MaybeCodeSlashCommandSuggestion } from "../slash-commands.js";
import type { MaybeCodeUiActionRegistry } from "./actions.js";
import { FileMentionController } from "./file-mention-controller.js";
import type { MaybeCodeTerminalViewOptions } from "./terminal-view-options.js";

interface ComposerHost {
  readonly theme: () => TuiTheme;
  readonly editorOptions: () => Pick<EditorOptions, "clipboard" | "onInvalidate" | "onError" | "keybindings">;
  readonly setStatus: (status: string) => void;
  readonly uiActions: MaybeCodeUiActionRegistry;
  readonly transcript: ScrollView;
}

export class TerminalComposer {
  readonly editor: Editor;
  private readonly inputHistory: EditorHistory;
  private readonly fileMentions: FileMentionController;
  private readonly attachmentsManager = new ComposerAttachmentManager();
  private suggestionList: SelectList<MaybeCodeSlashCommandSuggestion>;
  private suggestions: readonly MaybeCodeSlashCommandSuggestion[] = [];
  private suggestionMode: "slash" | "mention" | undefined;
  private suggestionsVisible = false;
  private suggestionVersion = 0;
  private submissionTail: Promise<void> | undefined;
  private submissionEpoch = 0;
  private disposed = false;

  constructor(
    private readonly options: MaybeCodeTerminalViewOptions,
    private readonly host: ComposerHost,
  ) {
    this.fileMentions = new FileMentionController(options.workspace, options.mentionFiles);
    this.inputHistory = options.inputHistory ?? new EditorHistory();
    this.editor = new Editor({
      ...host.editorOptions(),
      history: this.inputHistory,
      placeholder: "Ask MaybeCode…",
      promptStyle: this.theme.accent,
      placeholderStyle: this.theme.dim,
      onPaste: (text) => this.handleEditorPaste(text),
      onSubmit: (value) => this.submit(value),
      onChange: (value) => this.refreshSuggestions(value),
    });
    this.suggestionList = this.createSuggestionList();
  }

  get hasSuggestions(): boolean {
    return this.suggestionsVisible;
  }

  get suggestionRegion() {
    if (!this.suggestionsVisible) return undefined;
    return {
      height: Math.min(7, this.suggestions.length + 2),
      component: this.suggestionList,
      title: this.suggestionMode === "mention" ? " Files " : " Commands ",
    };
  }

  updateTheme(): void {
    this.editor.setStyles({ promptStyle: this.theme.accent, placeholderStyle: this.theme.dim });
    this.suggestionList = this.createSuggestionList();
  }

  cancel(): void {
    this.submissionEpoch++;
    this.options.onCancel?.();
  }

  dispose(): void {
    this.disposed = true;
    this.editor.dispose?.();
    this.suggestionVersion++;
  }

  private get theme(): TuiTheme {
    return this.host.theme();
  }

  private get uiActions(): MaybeCodeUiActionRegistry {
    return this.host.uiActions;
  }

  private get transcript(): ScrollView {
    return this.host.transcript;
  }

  private setStatus(status: string): void {
    this.host.setStatus(status);
  }

  handleKey(stroke: KeyStroke): boolean | undefined {
    if (
      stroke.key === "backspace" &&
      !stroke.ctrl &&
      !stroke.alt &&
      !stroke.meta &&
      this.editor.value === "" &&
      this.attachmentsManager.count > 0
    ) {
      this.attachmentsManager.removeLast();
      this.options.onAttachmentsChange?.(this.attachmentsManager.list);
      this.options.onInvalidate?.();
      return true;
    }
    if (!(this.editor.value.startsWith("/") || this.suggestionMode === "mention")) return undefined;
    if (stroke.key === "escape" && this.suggestionsVisible) {
      this.hideSuggestions();
      return true;
    }
    if (this.suggestionsVisible && isSuggestionNavigation(stroke.key) && !stroke.shift && !stroke.ctrl && !stroke.alt) {
      return this.suggestionList.handleKey(stroke);
    }
    if (stroke.key === "tab" && !stroke.shift) {
      this.completeSuggestion(false);
      return true;
    }
    if (
      stroke.key === "enter" &&
      this.suggestionsVisible &&
      !stroke.shift &&
      !stroke.ctrl &&
      !stroke.alt &&
      !stroke.meta
    ) {
      this.completeSuggestion(this.suggestionMode !== "mention");
      return true;
    }
    return undefined;
  }

  get attachments(): readonly ComposerAttachment[] {
    return this.attachmentsManager.list;
  }

  addImageAttachment(filePath: string): ComposerAttachment {
    const attachment = this.attachmentsManager.addImagePath(filePath);
    this.options.onAttachmentsChange?.(this.attachmentsManager.list);
    this.options.onInvalidate?.();
    return attachment;
  }

  removeAttachment(id: string): boolean {
    const removed = this.attachmentsManager.remove(id);
    if (removed) {
      this.options.onAttachmentsChange?.(this.attachmentsManager.list);
      this.options.onInvalidate?.();
    }
    return removed;
  }

  clearAttachments(): readonly ComposerAttachment[] {
    const removed = this.attachmentsManager.clear();
    if (removed.length > 0) {
      this.options.onAttachmentsChange?.(this.attachmentsManager.list);
      this.options.onInvalidate?.();
    }
    return removed;
  }

  private submit(value: string, completeCommand = true): void {
    const pendingAttachments = [...this.attachmentsManager.list];
    if (this.disposed || (value.trim() === "" && pendingAttachments.length === 0)) return;
    if (value.trim() !== "") {
      this.fileMentions.recordTextSelections(value);
      this.inputHistory.record(value);
    }
    this.editor.setValue("");
    this.hideSuggestions();
    this.setStatus("Running");
    const epoch = this.submissionEpoch;
    const submit = () =>
      this.disposed || epoch !== this.submissionEpoch
        ? undefined
        : this.resolveSubmission(value, completeCommand, epoch, pendingAttachments);
    const previous = this.submissionTail;
    const pending = (previous ? previous.then(submit) : Promise.resolve(submit()))
      .then(
        (status) => {
          if (epoch === this.submissionEpoch)
            this.setStatus(status ?? (this.options.isRunning?.() ? "Running" : "Ready"));
        },
        (error: unknown) => {
          if (this.disposed || epoch !== this.submissionEpoch) return;
          if (this.editor.value === "") this.editor.setValue(value);
          this.setStatus(`Error: ${error instanceof Error ? error.message : String(error)}`);
        },
      )
      .finally(() => {
        if (this.submissionTail === pending) this.submissionTail = undefined;
      });
    this.submissionTail = pending;
  }

  private async resolveSubmission(
    value: string,
    completeCommand: boolean,
    epoch: number,
    attachments: readonly ComposerAttachment[],
  ): Promise<string | undefined> {
    let submission = value;
    if (completeCommand && value.startsWith("/")) {
      const suggestions = await this.suggestionsFor(value);
      if (suggestions.length === 1) submission = suggestions[0]?.value ?? value;
    }
    if (this.disposed || epoch !== this.submissionEpoch) return undefined;
    const uiResult = this.uiActions.executeCommand(submission);
    if (uiResult.matched) return uiResult.status;
    this.transcript.scrollToEnd();
    let recorded = false;
    const displayText =
      submission.trim() !== "" ? submission : attachments.map((item) => `[image: ${item.label}]`).join(" ");
    const recordAcceptedInput = (): void => {
      if (recorded) return;
      recorded = true;
      if (this.options.recordInput?.(displayText) ?? true) {
        this.options.store.appendUser(displayText);
      }
    };
    await this.options.onSubmit(submission, recordAcceptedInput, attachments.length > 0 ? attachments : undefined);
    recordAcceptedInput();
    if (this.attachmentsManager.count > 0) this.clearAttachments();
    return undefined;
  }

  private refreshSuggestions(value: string): void {
    const version = ++this.suggestionVersion;
    if (value.startsWith("/")) {
      this.fileMentions.clear();
      this.suggestionMode = "slash";
      this.suggestionsFor(value).then(
        (suggestions) => {
          if (version !== this.suggestionVersion || value !== this.editor.value) return;
          this.applySuggestions(suggestions, "slash");
        },
        () => {
          if (version === this.suggestionVersion) this.hideSuggestions();
        },
      );
      return;
    }
    const cursorOffset = this.editor.valueCursorOffset;
    const mention = this.fileMentions.detect(value, cursorOffset);
    if (mention === undefined) {
      this.hideSuggestions();
      return;
    }
    this.suggestionMode = "mention";
    this.fileMentions.suggestions(value, cursorOffset).then(
      (suggestions) => {
        if (version !== this.suggestionVersion || value !== this.editor.value) return;
        this.applySuggestions(suggestions, "mention");
      },
      () => {
        if (version === this.suggestionVersion) this.hideSuggestions();
      },
    );
  }

  private applySuggestions(suggestions: readonly MaybeCodeSlashCommandSuggestion[], mode: "slash" | "mention"): void {
    this.suggestions = suggestions;
    this.suggestionMode = suggestions.length > 0 ? mode : undefined;
    this.suggestionList.setItems(
      suggestions.map((suggestion) => ({
        value: suggestion,
        label: suggestion.label,
        ...(suggestion.description === undefined ? {} : { description: suggestion.description }),
      })),
    );
    this.suggestionsVisible = suggestions.length > 0;
    this.options.onInvalidate?.();
  }

  private completeSuggestion(execute: boolean): void {
    const selected = this.suggestionList.selectedItem?.value ?? this.suggestions[0];
    if (selected === undefined) return;
    if (this.suggestionMode === "mention") {
      const applied = this.fileMentions.applyCompletion(this.editor.value, selected.value);
      this.hideSuggestions();
      if (applied !== undefined) {
        const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
        const cursorGraphemes = [...segmenter.segment(applied.value.slice(0, applied.cursorOffset))].length;
        this.editor.setValue(applied.value, cursorGraphemes);
      }
      return;
    }
    if (execute) {
      this.hideSuggestions();
      this.editor.setValue("");
      this.submit(selected.value, false);
      return;
    }
    const completion = commonPrefix(
      this.editor.value,
      this.suggestions.map((suggestion) => suggestion.value),
    );
    if (completion !== undefined) this.editor.setValue(completion);
  }

  private hideSuggestions(): void {
    this.suggestions = [];
    this.suggestionMode = undefined;
    this.suggestionsVisible = false;
    this.fileMentions.clear();
    this.suggestionList.setItems([]);
    this.options.onInvalidate?.();
  }

  private handleEditorPaste(text: string): boolean {
    const added = this.attachmentsManager.addFromPaste(text);
    if (added.length === 0) return false;
    this.options.onAttachmentsChange?.(this.attachmentsManager.list);
    this.options.onInvalidate?.();
    return true;
  }

  private createSuggestionList(): SelectList<MaybeCodeSlashCommandSuggestion> {
    const list = new SelectList<MaybeCodeSlashCommandSuggestion>(
      this.suggestions.map((suggestion) => ({
        value: suggestion,
        label: suggestion.label,
        ...(suggestion.description === undefined ? {} : { description: suggestion.description }),
      })),
      {
        selectedStyle: this.theme.selected,
        descriptionStyle: this.theme.muted,
        markerStyle: this.theme.accent,
        emptyLabel: "No matching items",
      },
    );
    list.setFocused(true);
    return list;
  }

  private async suggestionsFor(value: string): Promise<readonly MaybeCodeSlashCommandSuggestion[]> {
    const local = this.uiActions.suggestions(value);
    const controller = await (this.options.suggestions?.(value) ?? Promise.resolve([]));
    const seen = new Set<string>();
    return [...local, ...controller].filter((suggestion) => {
      if (seen.has(suggestion.value)) return false;
      seen.add(suggestion.value);
      return true;
    });
  }
}

function isSuggestionNavigation(key: string): boolean {
  return key === "up" || key === "down" || key === "pageup" || key === "pagedown";
}

function commonPrefix(input: string, values: readonly string[]): string | undefined {
  const candidates = values.filter((value) => value.startsWith(input));
  const first = candidates[0];
  if (first === undefined) return undefined;
  let length = first.length;
  for (const value of candidates.slice(1)) {
    length = Math.min(length, value.length);
    let index = input.length;
    while (index < length && value[index] === first[index]) index += 1;
    length = index;
  }
  return first.slice(0, length);
}

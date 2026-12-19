import type { UiClient, UiClientState } from "@sortedyuan/ui-client";
import { createChoiceMenu, type ChoiceMenuHandle } from "./choice-menu.js";
import { button, element, icon } from "./components.js";
import { COMPOSER_ATTACH_IMAGES_EVENT, createComposerImageManager } from "./composer-images.js";
import { createContextRing } from "./context-ring.js";
import { createReviewCommentChipBar, type DiffCommentStore, type DiffLineComment } from "./diff-comments.js";
import type { WebUiAttachmentProvider } from "./dom.js";
import { createFileAutocomplete, type WebUiFileSuggestionProvider } from "./file-autocomplete.js";
import type { createUiTasks } from "./tasks.js";
import type { WebUiLocale } from "./types.js";
import { composerText } from "./ui-text.js";

function extractImageFiles(list: FileList | null | undefined): File[] {
  if (!list) return [];
  return Array.from(list).filter((file) => file.type.startsWith("image/"));
}

export function createComposer(
  client: UiClient,
  tasks: ReturnType<typeof createUiTasks>,
  host: {
    readonly getState: () => UiClientState;
    readonly pending: () => boolean;
    readonly has: (name: string) => boolean;
    readonly act: (name: string, args?: Record<string, string>) => void;
    readonly submit: (text: string) => Promise<boolean>;
    readonly attachments?: WebUiAttachmentProvider;
    readonly suggestFiles?: WebUiFileSuggestionProvider;
    readonly reviewComments?: DiffCommentStore;
    readonly onJumpToReviewComment?: (comment: DiffLineComment) => void;
    readonly locale?: WebUiLocale;
  },
) {
  const { pending, has, act } = host;
  const copy = composerText(host.locale);
  const composerArea = element("div", "composer-area");
  const form = element("form", "composer");
  const composer = element("textarea");
  composer.rows = 2;
  composer.maxLength = 16_384;
  composer.placeholder = copy.placeholder;
  composer.setAttribute("aria-label", copy.inputAriaLabel);

  const images = createComposerImageManager();
  const fileAutocomplete = createFileAutocomplete(composer, host.suggestFiles);
  const reviewBar = host.reviewComments
    ? createReviewCommentChipBar(host.reviewComments, (comment) => host.onJumpToReviewComment?.(comment))
    : undefined;

  const toolbar = element("div", "composer-toolbar");
  const choices = element("div", "composer-choices");
  const rightActions = element("div", "composer-right");
  const contextRing = createContextRing();
  const send = element("button", "send-button");
  send.type = "submit";
  send.append(icon("send"));
  send.setAttribute("aria-label", copy.sendAriaLabel);
  const cancel = button(
    "",
    () => {
      const state = host.getState();
      const controls = state.snapshot?.controls;
      if (controls) tasks.run(client.interact(controls.cancelCommand));
      else act(state.snapshot?.product.resourceKind === "task" ? "task.cancel" : "run.cancel");
    },
    "send-button stop-button",
  );
  cancel.append(icon("stop"));
  cancel.setAttribute("aria-label", copy.cancelAriaLabel);
  cancel.hidden = true;
  rightActions.append(contextRing.root, cancel, send);
  const leftControls = element("div", "composer-left");
  leftControls.append(images.pickerButton, images.pickerInput, choices);
  toolbar.append(leftControls, rightActions);

  if (reviewBar) form.append(reviewBar.root);
  form.append(images.chipBar, fileAutocomplete.popup, composer, toolbar);
  composerArea.append(form);

  let draftKey = "new",
    selected: string | null = null;
  const drafts = new Map<string, string>();
  let choiceSignature = "";
  let choiceMenus: ChoiceMenuHandle[] = [];

  const clearChoiceMenus = (): void => {
    for (const menu of choiceMenus) menu.dispose();
    choiceMenus = [];
  };

  function updateComposer(): void {
    const state = host.getState();
    const text = composer.value.trim();
    const hasAttachments = Boolean(host.attachments?.hasAttachments());
    const hasImages = images.hasImages();
    const hasReviewComments = Boolean(host.reviewComments?.hasComments());
    const hasPayload = Boolean(text) || hasAttachments || hasImages || hasReviewComments;
    const controls = state.snapshot?.controls;
    const canSubmit =
      controls && text.startsWith("/")
        ? has(controls.inputCommand)
        : state.snapshot?.product.resourceKind === "task"
          ? has("task.submit") && !selected
          : has("message.submit");
    send.hidden = !cancel.hidden && (!hasPayload || !canSubmit);
    send.disabled = !hasPayload || pending() || state.connection !== "connected" || !canSubmit;
    images.setDisabled(composer.disabled || state.connection !== "connected");
    composer.rows = Math.min(8, Math.max(2, composer.value.split("\n").length));
  }

  const unsubscribeAttachments = host.attachments?.subscribe(() => updateComposer());
  const unsubscribeImages = images.subscribe(() => updateComposer());
  const unsubscribeReview = host.reviewComments?.subscribe(() => updateComposer());

  const onPaste = (event: ClipboardEvent) => {
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    const files: File[] = [];
    for (const item of Array.from(clipboard.items)) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length === 0) {
      files.push(...extractImageFiles(clipboard.files));
    }
    if (files.length === 0) return;
    event.preventDefault();
    images.addFiles(files).catch(() => undefined);
  };

  const onDragOver = (event: DragEvent) => {
    if (!event.dataTransfer?.types || !Array.from(event.dataTransfer.types).includes("Files")) return;
    event.preventDefault();
    form.classList.add("is-dragover");
  };

  const onDragLeave = (event: DragEvent) => {
    if (event.relatedTarget instanceof Node && form.contains(event.relatedTarget)) return;
    form.classList.remove("is-dragover");
  };

  const onDrop = (event: DragEvent) => {
    form.classList.remove("is-dragover");
    const imageFiles = extractImageFiles(event.dataTransfer?.files);
    if (imageFiles.length === 0) return;
    event.preventDefault();
    images.addFiles(imageFiles).catch(() => undefined);
  };

  const onAttachImagesEvent = (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const detail = event.detail as { readonly files?: readonly File[] } | null | undefined;
    if (detail?.files?.length) {
      images.addFiles(detail.files).catch(() => undefined);
    }
  };

  composer.addEventListener("paste", onPaste);
  form.addEventListener("dragover", onDragOver);
  form.addEventListener("dragleave", onDragLeave);
  form.addEventListener("drop", onDrop);
  form.addEventListener(COMPOSER_ATTACH_IMAGES_EVENT, onAttachImagesEvent);

  composer.oninput = () => {
    drafts.set(draftKey, composer.value);
    updateComposer();
  };
  composer.onkeydown = (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!send.disabled && !send.hidden) form.requestSubmit();
    }
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (send.disabled) return;
    const text = composer.value,
      key = draftKey,
      isSlash = text.trimStart().startsWith("/");
    const captured = !isSlash && host.attachments ? host.attachments.captureSubmission() : null;
    const capturedReview = !isSlash && host.reviewComments ? host.reviewComments.captureSubmission() : null;
    const capturedImages = !isSlash ? images.captureSubmission() : null;

    const segments = [captured?.prefix.trim(), capturedReview?.text.trim(), text.trim()].filter(
      (part): part is string => Boolean(part),
    );
    const payload = segments.length > 0 ? segments.join("\n\n") : text;
    const commandOptions = capturedImages ? { attachments: capturedImages.attachments } : undefined;
    const hasImagesPayload = Boolean(capturedImages?.attachments.length);

    tasks.run(
      (hasImagesPayload ? Promise.resolve(false) : host.submit(payload))
        .then((handled) =>
          handled
            ? undefined
            : client.command(
                host.getState().snapshot?.product.resourceKind === "task" ? "task.submit" : "message.submit",
                {
                  text: payload,
                },
                undefined,
                commandOptions,
              ),
        )
        .then(() => {
          drafts.delete(key);
          if (draftKey === key && composer.value === text) composer.value = "";
          if (captured) captured.commit();
          if (capturedReview) capturedReview.commit();
          if (capturedImages) capturedImages.commit();
          updateComposer();
        }),
    );
  };

  return {
    area: composerArea,
    form,
    textarea: composer,
    addImageFiles: (files: readonly File[]) => images.addFiles(files),
    dispose(): void {
      clearChoiceMenus();
      unsubscribeAttachments?.();
      unsubscribeImages();
      unsubscribeReview?.();
      composer.removeEventListener("paste", onPaste);
      form.removeEventListener("dragover", onDragOver);
      form.removeEventListener("dragleave", onDragLeave);
      form.removeEventListener("drop", onDrop);
      form.removeEventListener(COMPOSER_ATTACH_IMAGES_EVENT, onAttachImagesEvent);
      fileAutocomplete.dispose();
      reviewBar?.dispose();
      images.dispose();
    },
    select(nextSelected: string | null): void {
      const changedSelection = selected !== nextSelected;
      if (changedSelection) {
        drafts.set(draftKey, composer.value);
        selected = nextSelected;
        draftKey = selected ?? "new";
        composer.value = drafts.get(draftKey) ?? "";
        images.clear();
        host.reviewComments?.clear();
      }
    },
    selected: (): string | null => selected,
    fill(text: string): void {
      composer.value = text;
      composer.focus();
      drafts.set(draftKey, text);
      updateComposer();
    },
    forget(id: string): void {
      drafts.delete(id);
    },
    update(isTask: boolean, connected: boolean): void {
      const state = host.getState();
      const snapshot = state.snapshot;
      composer.placeholder = !connected
        ? "需要连接本地服务"
        : isTask && selected
          ? "当前任务已提交；新建任务以开始另一项工作"
          : isTask
            ? "描述任务、预期结果与约束 · Enter 发送"
            : "描述任务或输入 / 命令 · Enter 发送";
      composer.disabled = Boolean(isTask && selected);
      const choicesKey = JSON.stringify([snapshot?.choices, pending(), snapshot?.commands, state.connection]);
      if (choicesKey !== choiceSignature) {
        choiceSignature = choicesKey;
        clearChoiceMenus();
        choices.replaceChildren();
        for (const choice of snapshot?.choices ?? []) {
          const handle = createChoiceMenu({
            label: choice.label,
            value: choice.value,
            options: choice.options,
            disabled: !connected || pending() || !has(choice.command),
            onSelect: (value) => act(choice.command, { value }),
          });
          choiceMenus.push(handle);
          choices.append(handle.root);
        }
      }
      const controls = snapshot?.controls;
      contextRing.update(snapshot?.contextUsage);
      cancel.hidden = controls
        ? !(state.busy || controls.busy) || !has(controls.cancelCommand)
        : !has(isTask ? "task.cancel" : "run.cancel");
      cancel.disabled = !connected || (controls ? state.selecting : pending());
      updateComposer();
    },
  };
}

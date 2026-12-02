import type { UiClient, UiClientState } from "@sortedyuan/ui-client";
import { createChoiceMenu, type ChoiceMenuHandle } from "./choice-menu.js";
import { button, element, icon } from "./components.js";
import { createContextRing } from "./context-ring.js";
import type { WebUiAttachmentProvider } from "./dom.js";
import type { createUiTasks } from "./tasks.js";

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
  },
) {
  const { pending, has, act } = host;
  const composerArea = element("div", "composer-area");
  const form = element("form", "composer");
  const composer = element("textarea");
  composer.rows = 2;
  composer.maxLength = 16_384;
  composer.placeholder = "描述任务或输入 / 命令 · Enter 发送";
  composer.setAttribute("aria-label", "消息输入");
  const toolbar = element("div", "composer-toolbar");
  const choices = element("div", "composer-choices");
  const rightActions = element("div", "composer-right");
  const contextRing = createContextRing();
  const send = element("button", "send-button");
  send.type = "submit";
  send.append(icon("send"));
  send.setAttribute("aria-label", "发送消息");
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
  cancel.setAttribute("aria-label", "取消当前运行");
  cancel.hidden = true;
  rightActions.append(contextRing.root, cancel, send);
  toolbar.append(choices, rightActions);
  form.append(composer, toolbar);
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
    const hasPayload = Boolean(text) || hasAttachments;
    const controls = state.snapshot?.controls;
    const canSubmit =
      controls && text.startsWith("/")
        ? has(controls.inputCommand)
        : state.snapshot?.product.resourceKind === "task"
          ? has("task.submit") && !selected
          : has("message.submit");
    send.hidden = !cancel.hidden && (!hasPayload || !canSubmit);
    send.disabled = !hasPayload || pending() || state.connection !== "connected" || !canSubmit;
    composer.rows = Math.min(8, Math.max(2, composer.value.split("\n").length));
  }
  const unsubscribeAttachments = host.attachments?.subscribe(() => updateComposer());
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
    const prefix = captured?.prefix.trim() ?? "";
    const payload = prefix ? (text.trim() ? `${prefix}\n\n${text}` : prefix) : text;
    tasks.run(
      host
        .submit(payload)
        .then((handled) =>
          handled
            ? undefined
            : client.command(
                host.getState().snapshot?.product.resourceKind === "task" ? "task.submit" : "message.submit",
                {
                  text: payload,
                },
              ),
        )
        .then(() => {
          drafts.delete(key);
          if (draftKey === key && composer.value === text) composer.value = "";
          if (captured) captured.commit();
          updateComposer();
        }),
    );
  };

  return {
    area: composerArea,
    form,
    textarea: composer,
    dispose(): void {
      clearChoiceMenus();
      unsubscribeAttachments?.();
    },
    select(nextSelected: string | null): void {
      const changedSelection = selected !== nextSelected;
      if (changedSelection) {
        drafts.set(draftKey, composer.value);
        selected = nextSelected;
        draftKey = selected ?? "new";
        composer.value = drafts.get(draftKey) ?? "";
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

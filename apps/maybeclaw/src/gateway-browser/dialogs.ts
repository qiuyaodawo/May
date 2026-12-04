import type { UiClient } from "@sortedyuan/ui-client";
import { createFormField, createModalDialog, createStatusPill, type StatusPillTone } from "@sortedyuan/web-ui";

export interface GatewayBrowserState {
  disposed: boolean;
  readonly activeDialogs: Set<HTMLDialogElement>;
  readonly pendingActions: Set<Promise<void>>;
  readonly actionErrors: unknown[];
}

export type GatewayDialogs = ReturnType<typeof createGatewayDialogs>;

export interface GatewayBrowserContext {
  readonly client: UiClient;
  readonly state: GatewayBrowserState;
  readonly dialogs: GatewayDialogs;
  readonly data: (kind: string) => Promise<unknown>;
}

const STATUS_LABELS: Readonly<Record<string, readonly [string, StatusPillTone]>> = {
  active: ["[活动]", "ok"],
  running: ["[运行中]", "neutral"],
  completed: ["[已完成]", "ok"],
  failed: ["[失败]", "danger"],
  cancelled: ["[已取消]", "neutral"],
  pending: ["[待处理]", "warning"],
  archived: ["[已归档]", "neutral"],
  deleting: ["[正在删除]", "warning"],
  unloaded: ["[未加载]", "neutral"],
  unknown: ["[未知状态]", "warning"],
  delivered: ["[已送达]", "ok"],
  disabled: ["[已停用]", "neutral"],
};

export function createGatewayDialogs(client: UiClient, state: GatewayBrowserState, agents: () => Promise<void>) {
  const { activeDialogs, pendingActions, actionErrors } = state;

  function runAction(action: () => unknown, onError: (reason: unknown) => void = showError): void {
    const task = Promise.resolve()
      .then(action)
      .then(
        () => {
          // Completed without error.
        },
        (error) => {
          if (state.disposed) actionErrors.push(error);
          else onError(error);
        },
      )
      .catch((error) => {
        actionErrors.push(error);
      })
      .finally(() => {
        pendingActions.delete(task);
      });
    pendingActions.add(task);
  }

  function statusPill(status: string): HTMLElement {
    const entry = STATUS_LABELS[status];
    return createStatusPill(entry ? entry[0] : `[${status}]`, entry ? entry[1] : "neutral", "gateway-status-pill");
  }

  function modal(title: string) {
    if (state.disposed) {
      throw new Error("网关管理组件已释放。");
    }
    const handle = createModalDialog({
      title,
      className: "gateway-dialog",
      formClassName: "gateway-dialog-form",
      onClose: () => {
        activeDialogs.delete(handle.dialog);
      },
    });
    activeDialogs.add(handle.dialog);
    handle.actions.append(button("关闭", () => handle.close()));
    handle.open();
    return {
      form: handle.form,
      actions: handle.actions,
      dialog: handle.dialog,
      insert: handle.insert,
      fail: (reason: unknown) => handle.setError(reason, String(reason)),
    };
  }

  function showError(reason: unknown) {
    if (state.disposed) return;
    const view = modal("操作未完成");
    view.fail(reason);
  }

  function button(label: string, action: () => unknown, className = "button") {
    const control = document.createElement("button");
    control.type = "button";
    control.className = className;
    control.textContent = label;
    control.addEventListener("click", () => {
      runAction(action);
    });
    return control;
  }

  function field(view: ReturnType<typeof modal>, label: string, value = "", multiline = false) {
    const built = multiline
      ? createFormField({ label, value, kind: "textarea", rows: 5 })
      : createFormField({ label, value, kind: "input" });
    view.insert(built.root);
    return built.control;
  }

  function choice(view: ReturnType<typeof modal>, label: string, values: readonly [string, string][]) {
    const built = createFormField({ label, kind: "select", options: values });
    view.insert(built.root);
    return built.control;
  }

  function note(view: ReturnType<typeof modal>, text: string) {
    const paragraph = document.createElement("p");
    paragraph.className = "detail-note";
    paragraph.textContent = text;
    view.insert(paragraph);
  }

  function submit(view: ReturnType<typeof modal>, label: string, action: () => Promise<void>) {
    const control = document.createElement("button");
    control.type = "submit";
    control.textContent = label;
    control.className = "button primary";
    view.actions.append(control);
    view.form.onsubmit = (event) => {
      event.preventDefault();
      control.disabled = true;
      runAction(
        async () => {
          await action();
          view.dialog.close();
        },
        (reason) => {
          control.disabled = false;
          view.fail(reason);
        },
      );
    };
  }

  function collapsibleJson(view: ReturnType<typeof modal>, summaryText: string, dataValue: unknown) {
    const details = document.createElement("details");
    details.className = "gateway-diag";
    const summary = document.createElement("summary");
    summary.textContent = summaryText;
    const pre = document.createElement("pre");
    pre.className = "tool-content";
    pre.textContent = JSON.stringify(dataValue, null, 2);
    details.append(summary, pre);
    view.insert(details);
  }

  function entryFields(view: ReturnType<typeof modal>) {
    const kind = choice(view, "聊天入口", [
      ["", "仅通过控制端使用"],
      ["private", "平台私聊"],
      ["group", "平台群聊或话题"],
    ]);
    const account = field(view, "平台账户 ID，例如 telegram:123456");
    const conversation = field(view, "聊天 ID");
    const owner = field(view, "私聊用户 ID");
    const threadId = field(view, "话题 ID（可选）");
    return () =>
      kind.value
        ? {
            kind: kind.value,
            account: account.value.trim(),
            conversation: conversation.value.trim(),
            ...(kind.value === "private" ? { owner: owner.value.trim() } : {}),
            ...(threadId.value.trim() ? { threadId: threadId.value.trim() } : {}),
          }
        : undefined;
  }

  function agentChoices(view: ReturnType<typeof modal>, label: string, selected: readonly string[] = []) {
    const group = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = label;
    group.append(legend);
    const controls: HTMLInputElement[] = [];
    const fields = client.state.snapshot?.panels.find((panel) => panel.id === "agents")?.fields ?? [];
    if (!fields.length) {
      const tip = document.createElement("p");
      tip.textContent = "当前尚未配置 Agent。";
      const add = button("添加 Agent", () => {
        view.dialog.close();
        return agents();
      });
      group.append(tip, add);
    }
    for (const agent of fields) {
      const wrapper = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = agent.label;
      input.checked = selected.includes(agent.label);
      controls.push(input);
      wrapper.append(input, document.createTextNode(` ${agent.label} · ${agent.value}`));
      group.append(wrapper, document.createElement("br"));
    }
    view.insert(group);
    return () => controls.filter((input) => input.checked).map((input) => input.value);
  }

  return { statusPill, modal, button, field, choice, note, submit, collapsibleJson, entryFields, agentChoices };
}

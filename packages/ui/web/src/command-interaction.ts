import type { UiClient, UiForm } from "@sortedyuan/ui-client";
import { validateMcpHttpsUrl } from "./command-filter.js";
import { button, element } from "./components.js";

export function renderCommandInteractionPanel(
  client: UiClient,
  item: UiForm,
  appendError: (parent: HTMLElement, reason: unknown) => void,
): HTMLElement {
  const panel = element("section", "command-form");
  panel.setAttribute("aria-label", item.title);
  panel.append(element("h3", "", item.title), element("pre", "tool-content", item.detail));
  const evidence = element("pre", "tool-content", item.value);
  panel.append(evidence);

  const editor = element("textarea", "command-json");
  editor.rows = 8;
  editor.maxLength = 64 * 1024;
  editor.setAttribute("aria-label", "MCP JSON 内容");
  editor.value = item.mode === "review" ? item.value : "{}";
  if (item.editable) panel.append(editor);
  if (item.mode === "form") {
    panel.append(element("p", "", "按照上面的 JSON Schema 输入表单内容。请勿填写密码、API key 或支付凭据。"));
  }

  const preview = element("pre", "tool-content");
  preview.hidden = true;
  panel.append(preview);
  const actions = element("div", "command-actions");
  panel.append(actions);

  const send = async (action: string, content?: unknown) => {
    const controls = client.state.snapshot?.controls;
    if (!controls?.forms.some((form) => form.id === item.id)) throw new Error("交互已经结束。");
    await client.interact(controls.responseCommand, {
      id: item.id,
      action,
      ...(content === undefined ? {} : { content: JSON.stringify(content) }),
    });
  };

  const respond = (action: string, content?: unknown) => {
    for (const control of actions.querySelectorAll("button")) control.disabled = true;
    send(action, content).catch((reason) => {
      for (const control of actions.querySelectorAll("button")) control.disabled = false;
      appendError(panel, reason);
    });
  };

  actions.append(
    button("拒绝", () => respond("decline")),
    button("取消", () => respond("cancel")),
  );

  if (item.mode === "url") {
    const verifiedUrl = validateMcpHttpsUrl(item.url);
    if (!verifiedUrl) {
      appendError(panel, new Error("MCP URL 无效，仅允许不含凭据的 HTTPS 地址。请拒绝或取消该请求。"));
    } else {
      panel.append(element("p", "", `外部网站：${verifiedUrl.host}\n${verifiedUrl.href}`));
      const consent = button("同意访问此网站", () => {
        consent.remove();
        const link = element("a", "button", "打开外部网站");
        link.href = verifiedUrl.href;
        link.target = "_blank";
        link.rel = "noreferrer noopener";
        actions.append(link);
        actions.append(button("已完成网站操作，重试请求", () => respond("accept")));
      });
      actions.append(consent);
    }
    return panel;
  }

  let reviewed: string | undefined;
  const accept = button("确认发送", () => {
    if (reviewed !== editor.value) {
      appendError(panel, new Error("内容已改变，请重新预览。"));
      return;
    }
    const content: unknown = JSON.parse(editor.value);
    respond(
      "accept",
      item.mode === "review" ? (item.editable ? { json: JSON.stringify(content) } : undefined) : content,
    );
  });
  accept.disabled = true;
  actions.append(
    button("预览提交内容", () => {
      try {
        const content: unknown = JSON.parse(editor.value);
        if (item.mode === "form" && (!content || typeof content !== "object" || Array.isArray(content))) {
          throw new Error("表单内容必须为 JSON 对象。");
        }
        reviewed = editor.value;
        preview.textContent = JSON.stringify(content, null, 2);
        preview.hidden = false;
        accept.disabled = false;
      } catch (reason) {
        accept.disabled = true;
        appendError(panel, reason);
      }
    }),
    accept,
  );
  editor.oninput = () => {
    accept.disabled = true;
    reviewed = undefined;
  };
  return panel;
}

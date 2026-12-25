import { createErrorBanner, createFormField, createModalDialog } from "@sortedyuan/web-ui";
import type { DesktopBridgeApi, DesktopWorkspaceEntry, WorkspaceRuntimeSummary } from "../shared/types.js";
import { btn, el, svgIcon } from "./dom.js";

export { openSettingsDialog, type SettingsDialogOptions, type SettingsTab } from "./settings-dialog.js";

export function openAttachDialog(
  bridge: DesktopBridgeApi,
  onAttached: (result: { workspace: DesktopWorkspaceEntry; runtime: WorkspaceRuntimeSummary }) => void,
): void {
  const modal = createModalDialog({
    title: "附着外部本地宿主",
    className: "desktop-dialog desktop-attach-dialog",
    formClassName: "desktop-form",
  });

  const header = el("div", "desktop-dialog-header");
  const closeIcon = el("button", "icon-button");
  closeIcon.type = "button";
  closeIcon.setAttribute("aria-label", "关闭");
  closeIcon.append(svgIcon("close", 14));
  closeIcon.addEventListener("click", () => modal.close());
  modal.heading.replaceWith(header);
  header.append(modal.heading, closeIcon);

  const desc = el(
    "p",
    "desktop-dialog-desc",
    "连接到终端中通过 /web 或 --ui web 启动的 MaybeCode 服务（仅限 127.0.0.1 / localhost，断开不会停止外部进程）。",
  );

  const tabs = el("div", "desktop-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "附着方式");
  const urlTab = btn("终端 /web 链接", () => setMode("url"), "desktop-tab is-active");
  urlTab.setAttribute("role", "tab");
  urlTab.setAttribute("aria-selected", "true");
  const tokenTab = btn("地址 + 控制令牌", () => setMode("token"), "desktop-tab");
  tokenTab.setAttribute("role", "tab");
  tokenTab.setAttribute("aria-selected", "false");
  tabs.append(urlTab, tokenTab);

  const urlField = createFormField({
    label: "粘贴 /web 输出的一次性连接链接",
    labelClassName: "desktop-field desktop-label",
    type: "url",
    placeholder: "http://127.0.0.1:3940/#may-connect=...",
    autocomplete: "off",
  });

  const tokenGroup = el("div", "desktop-field-stack");
  tokenGroup.hidden = true;
  const hostField = createFormField({
    label: "本地服务地址",
    labelClassName: "desktop-field desktop-label",
    type: "url",
    placeholder: "http://127.0.0.1:3940",
  });
  const tokenField = createFormField({
    label: "MAYBECODE_CONTROL_TOKEN",
    labelClassName: "desktop-field desktop-label",
    type: "password",
    placeholder: "输入 32–256 位控制令牌（仅保存在内存）",
    autocomplete: "off",
  });
  tokenGroup.append(hostField.root, tokenField.root);

  const errorBanner = createErrorBanner("desktop-dialog-error");
  modal.actions.className = "desktop-dialog-actions";
  const cancelBtn = btn("取消", () => modal.close(), "button ghost");
  const submitBtn = el("button", "button primary", "连接并附着");
  submitBtn.type = "submit";
  modal.actions.append(cancelBtn, submitBtn);

  modal.insert(desc);
  modal.insert(tabs);
  modal.insert(urlField.root);
  modal.insert(tokenGroup);
  modal.insert(errorBanner.element);

  let mode: "url" | "token" = "url";
  const setMode = (next: "url" | "token") => {
    mode = next;
    urlTab.classList.toggle("is-active", mode === "url");
    urlTab.setAttribute("aria-selected", String(mode === "url"));
    tokenTab.classList.toggle("is-active", mode === "token");
    tokenTab.setAttribute("aria-selected", String(mode === "token"));
    urlField.setHidden(mode !== "url");
    tokenGroup.hidden = mode !== "token";
    errorBanner.clear();
    (mode === "url" ? urlField.control : hostField.control).focus();
  };

  modal.form.addEventListener("submit", (event) => {
    event.preventDefault();
    errorBanner.clear();
    submitBtn.disabled = true;
    const task =
      mode === "url"
        ? bridge.attachLoginUrl(urlField.control.value)
        : bridge.attachWithToken(hostField.control.value, tokenField.control.value);
    task
      .then((result) => {
        modal.close();
        onAttached(result);
      })
      .catch((error: unknown) => {
        errorBanner.show(error, "附着失败，请检查地址和令牌。");
      })
      .finally(() => {
        submitBtn.disabled = false;
      });
  });

  modal.open();
  urlField.control.focus();
}

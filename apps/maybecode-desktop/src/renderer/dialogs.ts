import { createErrorBanner, createFormField, createModalDialog } from "@sortedyuan/web-ui";
import type { DesktopBridgeApi, DesktopWorkspaceEntry, WorkspaceRuntimeSummary } from "../shared/types.js";
import { btn, el } from "./dom.js";

export function openAttachDialog(
  bridge: DesktopBridgeApi,
  onAttached: (result: { workspace: DesktopWorkspaceEntry; runtime: WorkspaceRuntimeSummary }) => void,
): void {
  const modal = createModalDialog({
    title: "附着外部本地宿主",
    className: "desktop-dialog",
    formClassName: "desktop-form",
  });

  const desc = el(
    "p",
    "desktop-dialog-desc",
    "连接到终端中通过 /web 或 --ui web 启动的 MaybeCode 服务。仅限 127.0.0.1 / localhost；断开附着不会停止外部进程。",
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
  const cancelBtn = btn("取消", () => modal.close());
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

export interface SettingsDialogOptions {
  readonly workspaces: readonly DesktopWorkspaceEntry[];
  readonly runtimes: ReadonlyMap<string, WorkspaceRuntimeSummary>;
  readonly focusWorkspaceId?: string;
  readonly onHostChanged: (restartedWorkspaceId?: string) => void;
}

export function openSettingsDialog(bridge: DesktopBridgeApi, options: SettingsDialogOptions): void {
  let unsubscribeRuntime: (() => void) | undefined;
  const modal = createModalDialog({
    title: "桌面设置与宿主状态",
    className: "desktop-dialog desktop-settings-dialog",
    formClassName: "desktop-form",
    onClose: () => {
      unsubscribeRuntime?.();
    },
  });
  modal.actions.remove();

  const header = el("div", "desktop-settings-header");
  modal.heading.replaceWith(header);
  header.append(
    modal.heading,
    btn("关闭", () => modal.close(), "text-button"),
  );

  const prefsSection = el("section", "desktop-section");
  prefsSection.append(el("h3", "desktop-section-title", "常规与并发"));

  const maxHostsField = el("div", "desktop-field-inline");
  const maxHostsLabel = el("label", "desktop-label", "最多同时运行的本地宿主数 (1–8)");
  const maxHostsInput = el("input", "token-input desktop-number-input");
  maxHostsInput.type = "number";
  maxHostsInput.min = "1";
  maxHostsInput.max = "8";
  maxHostsInput.value = "4";
  maxHostsField.append(maxHostsLabel, maxHostsInput);

  const trayField = el("label", "desktop-checkbox");
  const trayInput = el("input");
  trayInput.type = "checkbox";
  trayField.append(trayInput, el("span", "", "关闭主窗口时最小化到系统托盘（不中止运行中的任务）"));

  const binField = el("div", "desktop-field");
  binField.append(el("label", "desktop-label", "MaybeCode 本地宿主程序（仅可通过系统文件选择器指定）"));
  const binRow = el("div", "desktop-bin-row");
  const binDisplay = el("span", "desktop-bin-value", "使用内置默认路径");
  const prefsStatus = el("span", "desktop-status-msg");
  const clearBinBtn = btn("恢复默认", () => {
    bridge
      .clearMaybeCodeBinary()
      .then((saved) => {
        binDisplay.textContent = saved.maybecodeBin ?? "使用内置默认路径";
        clearBinBtn.hidden = true;
        prefsStatus.textContent = "已恢复默认宿主程序";
      })
      .catch((error: unknown) => {
        prefsStatus.textContent = error instanceof Error ? error.message : "重置失败";
      });
  });
  clearBinBtn.hidden = true;
  const pickBinBtn = btn("选择程序…", () => {
    bridge
      .pickMaybeCodeBinary()
      .then((saved) => {
        binDisplay.textContent = saved.maybecodeBin ?? "使用内置默认路径";
        clearBinBtn.hidden = !saved.maybecodeBin;
        prefsStatus.textContent = saved.maybecodeBin ? "已更新宿主程序" : "";
      })
      .catch((error: unknown) => {
        prefsStatus.textContent = error instanceof Error ? error.message : "选择程序失败";
      });
  });
  binRow.append(binDisplay, pickBinBtn, clearBinBtn);
  binField.append(binRow);

  const prefsFooter = el("div", "desktop-dialog-actions");
  const saveBtn = el("button", "button primary", "保存设置");
  saveBtn.type = "submit";
  prefsFooter.append(prefsStatus, saveBtn);
  prefsSection.append(maxHostsField, trayField, binField, prefsFooter);

  bridge
    .getPreferences()
    .then((prefs) => {
      maxHostsInput.value = String(prefs.maxActiveHosts);
      trayInput.checked = prefs.closeToTray;
      binDisplay.textContent = prefs.maybecodeBin ?? "使用内置默认路径";
      clearBinBtn.hidden = !prefs.maybecodeBin;
    })
    .catch(() => undefined);

  modal.form.addEventListener("submit", (event) => {
    event.preventDefault();
    saveBtn.disabled = true;
    prefsStatus.textContent = "正在保存…";
    bridge
      .setPreferences({
        maxActiveHosts: Number(maxHostsInput.value) || 4,
        closeToTray: trayInput.checked,
      })
      .then((saved) => {
        maxHostsInput.value = String(saved.maxActiveHosts);
        trayInput.checked = saved.closeToTray;
        prefsStatus.textContent = "已保存";
      })
      .catch((error: unknown) => {
        prefsStatus.textContent = error instanceof Error ? error.message : "保存失败";
      })
      .finally(() => {
        saveBtn.disabled = false;
      });
  });

  const hostsSection = el("section", "desktop-section");
  hostsSection.append(el("h3", "desktop-section-title", "工作区宿主与诊断日志"));

  const hostRows = el("div", "host-manager-list");
  const logHeader = el("div", "host-log-header");
  const logLabel = el("span", "desktop-label", "宿主日志（最近 200 行）");
  let currentWorkspaces: readonly DesktopWorkspaceEntry[] = options.workspaces;
  const currentRuntimes = new Map<string, WorkspaceRuntimeSummary>(options.runtimes);
  let selectedLogWorkspaceId =
    options.focusWorkspaceId ?? currentWorkspaces.find((ws) => ws.kind === "managed")?.id ?? null;

  const logPre = el("pre", "host-logs", "请选择托管工作区查看宿主日志。");

  const loadLogs = (workspaceId: string | null) => {
    selectedLogWorkspaceId = workspaceId;
    if (!workspaceId) {
      logPre.textContent = "暂无可查看的托管工作区日志。";
      return;
    }
    const ws = currentWorkspaces.find((item) => item.id === workspaceId);
    logLabel.textContent = ws ? `宿主日志 · ${ws.name}` : "宿主日志";
    logPre.textContent = "正在读取日志…";
    bridge
      .readHostLogs(workspaceId)
      .then((lines) => {
        logPre.textContent = lines.length ? lines.join("\n") : "（暂无日志输出，宿主可能尚未启动）";
        logPre.scrollTop = logPre.scrollHeight;
      })
      .catch((error: unknown) => {
        logPre.textContent = error instanceof Error ? error.message : "日志读取失败。";
      });
  };

  logHeader.append(
    logLabel,
    btn("刷新日志", () => loadLogs(selectedLogWorkspaceId), "text-button"),
  );

  const refreshHostStates = () => {
    Promise.all([bridge.listWorkspaces(), bridge.listRuntimeStates()])
      .then(([nextWorkspaces, nextRuntimes]) => {
        if (!modal.dialog.isConnected) return;
        currentWorkspaces = nextWorkspaces;
        currentRuntimes.clear();
        for (const item of nextRuntimes) currentRuntimes.set(item.workspaceId, item);
        renderHostRows();
      })
      .catch(() => undefined);
  };

  const renderHostRows = () => {
    hostRows.replaceChildren();
    if (currentWorkspaces.length === 0) {
      hostRows.append(el("div", "desktop-muted", "尚未添加任何本地工作区。"));
      return;
    }
    for (const ws of currentWorkspaces) {
      const runtime = currentRuntimes.get(ws.id);
      const row = el("div", "host-manager-row");
      const info = el("div", "host-manager-info");
      info.append(
        el("div", "host-manager-name", ws.name),
        el("div", "host-manager-meta", `${ws.path} · ${runtime?.status ?? "stopped"}`),
      );
      const rowActions = el("div", "host-manager-actions");
      if (ws.kind === "managed") {
        rowActions.append(
          btn("日志", () => loadLogs(ws.id), "text-button"),
          btn(
            runtime?.status === "running" ? "重启" : "启动",
            () => {
              bridge
                .restartHost(ws.id)
                .then(() => {
                  options.onHostChanged(ws.id);
                  refreshHostStates();
                  loadLogs(ws.id);
                })
                .catch(() => {
                  refreshHostStates();
                  loadLogs(ws.id);
                });
            },
            "text-button",
          ),
        );
        if (runtime?.status === "running" || runtime?.status === "starting") {
          rowActions.append(
            btn(
              "停止",
              () => {
                bridge
                  .stopHost(ws.id)
                  .then(() => {
                    options.onHostChanged();
                    refreshHostStates();
                  })
                  .catch(() => refreshHostStates());
              },
              "text-button",
            ),
          );
        }
      } else {
        rowActions.append(
          btn(
            "断开附着",
            () => {
              bridge
                .detachWorkspace(ws.id)
                .then(() => {
                  options.onHostChanged();
                  modal.close();
                })
                .catch(() => undefined);
            },
            "text-button",
          ),
        );
      }
      row.append(info, rowActions);
      hostRows.append(row);
    }
  };

  unsubscribeRuntime = bridge.onRuntimeChange((states) => {
    currentRuntimes.clear();
    for (const item of states) currentRuntimes.set(item.workspaceId, item);
    renderHostRows();
  });

  renderHostRows();
  hostsSection.append(hostRows, logHeader, logPre);
  modal.insert(prefsSection);
  modal.insert(hostsSection);
  modal.open();
  if (selectedLogWorkspaceId) loadLogs(selectedLogWorkspaceId);
}

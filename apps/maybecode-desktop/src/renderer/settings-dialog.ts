import { createModalDialog } from "@sortedyuan/web-ui";
import type { DesktopBridgeApi, DesktopWorkspaceEntry, WorkspaceRuntimeSummary } from "../shared/types.js";
import { btn, el, svgIcon } from "./dom.js";
import { workspaceDotClass } from "./workspace-switcher-model.js";

export type SettingsTab = "general" | "hosts";

export interface SettingsDialogOptions {
  readonly workspaces: readonly DesktopWorkspaceEntry[];
  readonly runtimes: ReadonlyMap<string, WorkspaceRuntimeSummary>;
  readonly focusWorkspaceId?: string;
  readonly initialTab?: SettingsTab;
  readonly onHostChanged: (restartedWorkspaceId?: string) => void;
}

const MIN_HOSTS = 1;
const MAX_HOSTS = 8;

export function openSettingsDialog(bridge: DesktopBridgeApi, options: SettingsDialogOptions): void {
  let unsubscribeRuntime: (() => void) | undefined;
  const modal = createModalDialog({
    title: "设置",
    className: "desktop-dialog desktop-settings-dialog",
    formClassName: "settings-shell",
    onClose: () => {
      unsubscribeRuntime?.();
    },
  });
  modal.actions.remove();
  modal.heading.remove();

  // Left navigation sidebar
  const nav = el("nav", "settings-nav");
  nav.setAttribute("aria-label", "设置分类");
  nav.append(el("div", "settings-nav-title", "设置"));

  const navList = el("div", "settings-nav-list");
  navList.setAttribute("role", "tablist");
  navList.setAttribute("aria-orientation", "vertical");

  const makeNavTab = (tab: SettingsTab, iconName: "settings" | "terminal", label: string) => {
    const item = el("button", "settings-nav-item");
    item.type = "button";
    item.setAttribute("role", "tab");
    item.dataset.settingsTab = tab;
    item.append(svgIcon(iconName, 14), el("span", "", label));
    item.addEventListener("click", () => selectTab(tab));
    return item;
  };

  const generalTabBtn = makeNavTab("general", "settings", "常规");
  const hostsTabBtn = makeNavTab("hosts", "terminal", "工作区与宿主");
  navList.append(generalTabBtn, hostsTabBtn);
  nav.append(navList);

  // Right content area
  const main = el("div", "settings-main");
  const paneHeader = el("div", "settings-pane-header");
  const paneTitle = el("h2", "settings-pane-title", "常规");
  const headerRight = el("div", "settings-pane-header-right");
  const statusHint = el("span", "settings-save-status");
  statusHint.setAttribute("role", "status");

  const closeBtn = el("button", "icon-button desktop-settings-close");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "关闭");
  closeBtn.title = "关闭";
  closeBtn.append(svgIcon("close", 14), el("span", "sr-only", "关闭"));
  closeBtn.addEventListener("click", () => modal.close());

  headerRight.append(statusHint, closeBtn);
  paneHeader.append(paneTitle, headerRight);

  const paneBody = el("div", "settings-pane-body");

  // --- General pane ---
  const generalPane = el("div", "settings-pane");
  generalPane.setAttribute("role", "tabpanel");

  const generalGroup = el("div", "settings-group");

  let maxHosts = 4;
  let closeToTray = false;
  let savingPrefs = false;

  const setStatus = (text: string) => {
    statusHint.textContent = text;
  };

  const persistPreferences = () => {
    if (savingPrefs) return;
    savingPrefs = true;
    setStatus("正在保存…");
    bridge
      .setPreferences({ maxActiveHosts: maxHosts, closeToTray })
      .then((saved) => {
        maxHosts = saved.maxActiveHosts;
        closeToTray = saved.closeToTray;
        syncPrefControls();
        setStatus("已自动保存");
      })
      .catch((error: unknown) => {
        setStatus(error instanceof Error ? error.message : "保存失败");
      })
      .finally(() => {
        savingPrefs = false;
      });
  };

  // Row 1: Max active hosts stepper
  const hostsRow = el("div", "settings-row");
  const hostsInfo = el("div", "settings-row-info");
  hostsInfo.append(
    el("div", "settings-row-title", "本地宿主并发上限"),
    el("div", "settings-row-desc", "最多同时保持运行的本地工作区宿主数量（1–8）"),
  );
  const stepper = el("div", "settings-stepper");
  const decBtn = btn(
    "−",
    () => {
      if (maxHosts <= MIN_HOSTS) return;
      maxHosts -= 1;
      syncPrefControls();
      persistPreferences();
    },
    "settings-stepper-btn",
  );
  decBtn.setAttribute("aria-label", "减少本地宿主并发上限");
  const stepperVal = el("span", "settings-stepper-value", String(maxHosts));
  const incBtn = btn(
    "+",
    () => {
      if (maxHosts >= MAX_HOSTS) return;
      maxHosts += 1;
      syncPrefControls();
      persistPreferences();
    },
    "settings-stepper-btn",
  );
  incBtn.setAttribute("aria-label", "增加本地宿主并发上限");
  stepper.append(decBtn, stepperVal, incBtn);
  hostsRow.append(hostsInfo, stepper);

  // Row 2: Close to tray switch
  const trayRow = el("label", "settings-row settings-row-interactive");
  const trayInfo = el("div", "settings-row-info");
  trayInfo.append(
    el("div", "settings-row-title", "关闭窗口时最小化到系统托盘"),
    el("div", "settings-row-desc", "保留后台运行中的任务，点击托盘图标即可恢复窗口"),
  );
  const traySwitch = el("span", "desktop-switch");
  const trayInput = el("input");
  trayInput.type = "checkbox";
  trayInput.setAttribute("role", "switch");
  const trayTrack = el("span", "desktop-switch-track");
  trayTrack.setAttribute("aria-hidden", "true");
  traySwitch.append(trayInput, trayTrack);
  trayInput.addEventListener("change", () => {
    closeToTray = trayInput.checked;
    persistPreferences();
  });
  trayRow.append(trayInfo, traySwitch);

  // Row 3: Custom MaybeCode binary path
  const binRow = el("div", "settings-row settings-row-stack");
  const binInfo = el("div", "settings-row-info");
  binInfo.append(
    el("div", "settings-row-title", "MaybeCode 本地宿主程序"),
    el("div", "settings-row-desc", "留空将使用内置默认路径；仅可通过系统文件选择器指定"),
  );
  const binControl = el("div", "desktop-bin-row");
  const binDisplay = el("span", "desktop-bin-value", "使用内置默认路径");
  const clearBinBtn = btn(
    "恢复默认",
    () => {
      bridge
        .clearMaybeCodeBinary()
        .then((saved) => {
          binDisplay.textContent = saved.maybecodeBin ?? "使用内置默认路径";
          clearBinBtn.hidden = true;
          setStatus("已恢复默认宿主程序");
        })
        .catch((error: unknown) => {
          setStatus(error instanceof Error ? error.message : "重置失败");
        });
    },
    "text-button",
  );
  clearBinBtn.hidden = true;
  const pickBinBtn = btn(
    "选择程序…",
    () => {
      bridge
        .pickMaybeCodeBinary()
        .then((saved) => {
          binDisplay.textContent = saved.maybecodeBin ?? "使用内置默认路径";
          clearBinBtn.hidden = !saved.maybecodeBin;
          if (saved.maybecodeBin) setStatus("已更新宿主程序");
        })
        .catch((error: unknown) => {
          setStatus(error instanceof Error ? error.message : "选择程序失败");
        });
    },
    "button settings-inline-btn",
  );
  binControl.append(binDisplay, pickBinBtn, clearBinBtn);
  binRow.append(binInfo, binControl);

  generalGroup.append(hostsRow, trayRow, binRow);
  generalPane.append(generalGroup);

  const syncPrefControls = () => {
    stepperVal.textContent = String(maxHosts);
    decBtn.disabled = maxHosts <= MIN_HOSTS;
    incBtn.disabled = maxHosts >= MAX_HOSTS;
    trayInput.checked = closeToTray;
  };

  bridge
    .getPreferences()
    .then((prefs) => {
      maxHosts = prefs.maxActiveHosts;
      closeToTray = prefs.closeToTray;
      binDisplay.textContent = prefs.maybecodeBin ?? "使用内置默认路径";
      clearBinBtn.hidden = !prefs.maybecodeBin;
      syncPrefControls();
    })
    .catch(() => undefined);

  // --- Hosts & logs pane ---
  const hostsPane = el("div", "settings-pane");
  hostsPane.setAttribute("role", "tabpanel");

  const hostRows = el("div", "host-manager-list");
  const logBox = el("div", "host-log-box");
  const logHeader = el("div", "host-log-header");
  const logLabel = el("span", "host-log-title", "宿主日志（最近 200 行）");

  let currentWorkspaces: readonly DesktopWorkspaceEntry[] = options.workspaces;
  const currentRuntimes = new Map<string, WorkspaceRuntimeSummary>(options.runtimes);
  let selectedLogWorkspaceId =
    options.focusWorkspaceId ?? currentWorkspaces.find((ws) => ws.kind === "managed")?.id ?? null;

  const logPre = el("pre", "host-logs", "请选择托管工作区查看宿主日志。");

  const loadLogs = (workspaceId: string | null) => {
    selectedLogWorkspaceId = workspaceId;
    renderHostRows();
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
  logBox.append(logHeader, logPre);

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
      const status = runtime?.status ?? "stopped";
      const isSelected = ws.id === selectedLogWorkspaceId;
      const row = el("div", `host-manager-row${isSelected ? " is-selected" : ""}`);

      const info = el("div", "host-manager-info");
      const titleRow = el("div", "host-manager-title-row");
      const dot = el("span", workspaceDotClass(runtime));
      dot.setAttribute("aria-hidden", "true");
      const badge = el("span", `host-status-pill status-${status}`, status);
      titleRow.append(dot, el("span", "host-manager-name", ws.name), badge);
      info.append(titleRow, el("div", "host-manager-meta", ws.path));

      const rowActions = el("div", "host-manager-actions");
      if (ws.kind === "managed") {
        rowActions.append(
          btn("日志", () => loadLogs(ws.id), "text-button"),
          btn(
            status === "running" ? "重启" : "启动",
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
        if (status === "running" || status === "starting") {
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

  hostsPane.append(hostRows, logBox);

  let logsLoadedOnce = false;
  const selectTab = (tab: SettingsTab) => {
    const isGeneral = tab === "general";
    generalTabBtn.classList.toggle("is-active", isGeneral);
    generalTabBtn.setAttribute("aria-selected", String(isGeneral));
    hostsTabBtn.classList.toggle("is-active", !isGeneral);
    hostsTabBtn.setAttribute("aria-selected", String(!isGeneral));
    generalPane.hidden = !isGeneral;
    hostsPane.hidden = isGeneral;
    paneTitle.textContent = isGeneral ? "常规" : "工作区与宿主";
    if (!isGeneral && !logsLoadedOnce && selectedLogWorkspaceId) {
      logsLoadedOnce = true;
      loadLogs(selectedLogWorkspaceId);
    }
  };

  unsubscribeRuntime = bridge.onRuntimeChange((states) => {
    currentRuntimes.clear();
    for (const item of states) currentRuntimes.set(item.workspaceId, item);
    renderHostRows();
  });

  paneBody.append(generalPane, hostsPane);
  main.append(paneHeader, paneBody);
  modal.form.append(nav, main);
  modal.form.addEventListener("submit", (event) => event.preventDefault());

  renderHostRows();
  syncPrefControls();
  selectTab(options.initialTab ?? "general");
  modal.open();
}

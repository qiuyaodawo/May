import { UiClient } from "@sortedyuan/ui-client";
import { mountWebUI, type WebUiPreferenceStorage } from "@sortedyuan/web-ui";
import type { DesktopBridgeApi, DesktopWorkspaceEntry, WorkspaceRuntimeSummary } from "../shared/types.js";
import { openAttachDialog, openSettingsDialog } from "./dialogs.js";
import { btn, el, svgIcon } from "./dom.js";
import { createDropFilesController } from "./drop-files.js";
import { extensions } from "./extensions.js";
import { createOnboardingView } from "./onboarding-dialog.js";
import { createWorkspaceSwitcher } from "./workspace-switcher.js";

const THEME_STORAGE_KEY = "may.ui.theme.v1";

function createDesktopUiStorage(
  bridge: DesktopBridgeApi,
  initial: Readonly<Record<string, string>>,
): WebUiPreferenceStorage {
  const cache = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string): string | null {
      return cache.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      cache.set(key, value);
      bridge.setUiState(key, value).catch(() => undefined);
    },
  };
}

function applySavedThemeEarly(storage: WebUiPreferenceStorage): void {
  try {
    const raw = storage.getItem(THEME_STORAGE_KEY);
    const root = document.documentElement;
    root.dataset.theme = "monochrome";
    if (!raw) {
      root.dataset.mode = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
      return;
    }
    const parsed = JSON.parse(raw) as { mode?: string };
    if (parsed.mode === "dark" || parsed.mode === "light") {
      root.dataset.mode = parsed.mode;
    } else {
      root.dataset.mode = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
  } catch {
    // Ignore malformed theme state.
  }
}

async function startDesktopApp(): Promise<void> {
  const root = document.getElementById("desktop-root");
  if (!root) return;

  const bridge: DesktopBridgeApi | undefined = window.maybecodeDesktop;
  if (!bridge) {
    root.replaceChildren(
      el("div", "desktop-state-overlay", "未检测到 Electron 桌面桥接接口。请通过 MaybeCode Desktop 启动此页面。"),
    );
    return;
  }

  const bootstrap = await bridge.bootstrap();
  const uiStorage = createDesktopUiStorage(bridge, bootstrap.uiState ?? {});
  applySavedThemeEarly(uiStorage);
  document.documentElement.dataset.platform = bootstrap.platform;

  let workspaces: readonly DesktopWorkspaceEntry[] = [];
  const runtimeMap = new Map<string, WorkspaceRuntimeSummary>();
  let activeWorkspaceId: string | null = null;
  let workbenchMountedFor: string | null = null;
  let pendingFocusWorkspaceId: string | null = null;
  let initialized = false;
  let openRequestId = 0;
  let activeDispose: (() => Promise<void>) | null = null;

  const shell = el("div", "desktop-shell");
  const fallbackSidebar = el("aside", "desktop-fallback-sidebar");
  fallbackSidebar.hidden = true;
  const fallbackBrand = el("div", "brand");
  const fallbackBody = el("div", "desktop-fallback-body");
  const fallbackFooter = el("div", "sidebar-footer");
  const fallbackStatus = el("span", "desktop-fallback-status", "宿主未连接");
  fallbackFooter.append(fallbackStatus);
  fallbackSidebar.append(fallbackBrand, fallbackBody, fallbackFooter);

  const stage = el("div", "desktop-stage");

  const attachedBanner = el("div", "attached-banner");
  attachedBanner.hidden = true;
  const attachedLabel = el("span", "attached-banner-text");
  const detachBannerBtn = btn(
    "断开附着",
    () => {
      if (!activeWorkspaceId) return;
      handleDetachWorkspace(activeWorkspaceId).catch(() => undefined);
    },
    "text-button",
  );
  attachedBanner.append(attachedLabel, detachBannerBtn);

  const workbenchHost = el("div", "workbench-host");
  const stateOverlay = el("div", "desktop-state-overlay");
  stateOverlay.hidden = true;

  const dropFiles = createDropFilesController(bridge);

  const renderSwitcher = () => {
    switcher.update(workspaces, runtimeMap, activeWorkspaceId);
  };

  const dockSwitcherToFallback = (visible: boolean) => {
    fallbackSidebar.hidden = !visible;
    if (visible) {
      if (switcher.root.parentElement !== fallbackBrand) {
        fallbackBrand.replaceChildren(switcher.root);
      }
      if (switcher.footerActions.parentElement !== fallbackFooter) {
        fallbackFooter.append(switcher.footerActions);
      }
      switcher.attachInboxHost(fallbackSidebar);
    }
  };

  const unmountWorkbench = async () => {
    workbenchMountedFor = null;
    dropFiles.bindWorkbench(null);
    if (activeDispose) {
      const dispose = activeDispose;
      activeDispose = null;
      await dispose().catch(() => undefined);
    }
    workbenchHost.replaceChildren();
    attachedBanner.hidden = true;
  };

  const renderEmptyState = () => {
    dockSwitcherToFallback(false);
    stateOverlay.replaceChildren();
    stateOverlay.hidden = false;
    const card = el("section", "desktop-empty");
    card.append(
      el("h1", "desktop-empty-title", "MaybeCode Desktop"),
      el("p", "desktop-empty-sub", "打开本地项目文件夹以启动隔离宿主，或附着终端中的 /web 会话。"),
    );
    const actions = el("div", "desktop-empty-actions");
    actions.append(
      btn(
        "打开本地项目文件夹",
        () => {
          handleAddWorkspace().catch(() => undefined);
        },
        "button primary",
      ),
      btn("附着终端 /web 会话", () => openAttach(), "button"),
    );
    card.append(actions);
    stateOverlay.append(card);
  };

  const renderHostState = (workspace: DesktopWorkspaceEntry, kind: "starting" | "error", errorMessage?: string) => {
    dockSwitcherToFallback(workspaces.length > 0);
    fallbackStatus.textContent = kind === "starting" ? "正在启动宿主…" : "宿主未连接";
    stateOverlay.replaceChildren();
    stateOverlay.hidden = false;
    const card = el("section", "desktop-host-state");
    if (kind === "starting") {
      card.append(
        el("div", "desktop-spinner"),
        el("h2", "", `正在启动 ${workspace.name}`),
        el("p", "desktop-muted", workspace.path),
      );
    } else {
      card.append(
        svgIcon("alert", 20),
        el("h2", "", `无法连接到 ${workspace.name}`),
        el("p", "desktop-error-detail", errorMessage ?? "本地宿主启动失败。"),
      );
      const actions = el("div", "desktop-empty-actions");
      if (workspace.kind === "attached") {
        actions.append(
          btn("重新附着", () => openAttach(), "button primary"),
          btn(
            "断开附着",
            () => {
              handleDetachWorkspace(workspace.id).catch(() => undefined);
            },
            "button",
          ),
        );
      } else {
        actions.append(
          btn(
            "重试启动",
            () => {
              selectWorkspace(workspace.id).catch(() => undefined);
            },
            "button primary",
          ),
          btn("查看宿主日志", () => openSettings(workspace.id), "button"),
          btn(
            "在文件夹中打开",
            () => {
              bridge.openInFolder(workspace.id).catch(() => undefined);
            },
            "button",
          ),
        );
      }
      card.append(actions);
    }
    stateOverlay.append(card);
  };

  const handleActiveHostUnavailable = () => {
    if (!activeWorkspaceId || workbenchMountedFor !== activeWorkspaceId) return;
    const summary = runtimeMap.get(activeWorkspaceId);
    if (summary && (summary.status === "running" || summary.status === "starting")) return;
    const workspace = workspaces.find((item) => item.id === activeWorkspaceId);
    if (!workspace) return;
    const requestId = ++openRequestId;
    const message =
      summary?.error ?? (workspace.kind === "attached" ? "外部附着宿主已断开连接。" : "本地工作区宿主已停止。");
    unmountWorkbench()
      .then(() => {
        if (requestId !== openRequestId || activeWorkspaceId !== workspace.id) return;
        renderHostState(workspace, "error", message);
      })
      .catch(() => undefined);
  };

  const syncData = async () => {
    const [nextWorkspaces, nextRuntimes] = await Promise.all([bridge.listWorkspaces(), bridge.listRuntimeStates()]);
    workspaces = nextWorkspaces;
    runtimeMap.clear();
    for (const item of nextRuntimes) runtimeMap.set(item.workspaceId, item);
    renderSwitcher();
    handleActiveHostUnavailable();
  };

  const selectWorkspace = async (workspaceId: string) => {
    const requestId = ++openRequestId;
    activeWorkspaceId = workspaceId;
    const workspace = workspaces.find((item) => item.id === workspaceId);
    renderSwitcher();
    if (!workspace) {
      bridge.setActiveWorkspace(null).catch(() => undefined);
      await unmountWorkbench();
      renderEmptyState();
      return;
    }

    bridge.setActiveWorkspace(workspaceId).catch(() => undefined);
    await unmountWorkbench();
    if (requestId !== openRequestId) return;

    const currentRuntime = runtimeMap.get(workspaceId);
    if (currentRuntime?.status !== "running") {
      renderHostState(workspace, "starting");
    }

    let runtime: WorkspaceRuntimeSummary;
    try {
      runtime = await bridge.openWorkspace(workspaceId);
    } catch (error: unknown) {
      if (requestId !== openRequestId) return;
      const msg = error instanceof Error ? error.message : "启动本地工作区宿主失败。";
      runtimeMap.set(workspaceId, { workspaceId, status: "error", error: msg });
      renderSwitcher();
      renderHostState(workspace, "error", msg);
      return;
    }

    if (requestId !== openRequestId) return;
    runtimeMap.set(workspaceId, runtime);
    renderSwitcher();

    if (runtime.status !== "running" || !runtime.proxyPath) {
      renderHostState(workspace, "error", runtime.error ?? "工作区宿主未返回可用通道。");
      return;
    }

    dockSwitcherToFallback(false);
    stateOverlay.hidden = true;
    stateOverlay.replaceChildren();
    if (workspace.kind === "attached") {
      attachedLabel.textContent = `已附着外部宿主 · ${workspace.path}（断开附着不会停止终端进程）`;
      attachedBanner.hidden = false;
    } else {
      attachedBanner.hidden = true;
    }

    const client = new UiClient(runtime.proxyPath);
    workbenchMountedFor = workspaceId;
    activeDispose = mountWebUI(workbenchHost, client, {
      title: workspace.name,
      kind: "session",
      extensions,
      storage: uiStorage,
      attachments: dropFiles.provider,
      notifications: false,
      sidebarHeader: switcher.root,
      sidebarFooterActions: switcher.footerActions,
      initialToken: Promise.resolve(bootstrap.sessionToken),
      connectionHint: "桌面客户端自动管理该工作区的本地宿主连接。",
    });
    switcher.attachInboxHost(workbenchHost.querySelector<HTMLElement>("aside.sidebar"));
    dropFiles.bindWorkbench(workbenchHost);
  };

  const handleAddWorkspace = async () => {
    const dir = await bridge.pickDirectory();
    if (!dir) return;
    const entry = await bridge.addWorkspace(dir);
    await syncData();
    await selectWorkspace(entry.id);
  };

  const handleRemoveWorkspace = async (workspaceId: string) => {
    if (activeWorkspaceId === workspaceId) {
      openRequestId += 1;
    }
    await bridge.removeWorkspace(workspaceId);
    await syncData();
    if (activeWorkspaceId === workspaceId) {
      openRequestId += 1;
      activeWorkspaceId = workspaces[0]?.id ?? null;
      if (activeWorkspaceId) {
        await selectWorkspace(activeWorkspaceId);
      } else {
        bridge.setActiveWorkspace(null).catch(() => undefined);
        await unmountWorkbench();
        renderEmptyState();
      }
    }
  };

  const handleDetachWorkspace = async (workspaceId: string) => {
    if (activeWorkspaceId === workspaceId) {
      openRequestId += 1;
    }
    await bridge.detachWorkspace(workspaceId);
    await syncData();
    if (activeWorkspaceId === workspaceId) {
      openRequestId += 1;
      activeWorkspaceId = workspaces[0]?.id ?? null;
      if (activeWorkspaceId) {
        await selectWorkspace(activeWorkspaceId);
      } else {
        bridge.setActiveWorkspace(null).catch(() => undefined);
        await unmountWorkbench();
        renderEmptyState();
      }
    }
  };

  const openAttach = () => {
    openAttachDialog(bridge, (result) => {
      syncData()
        .then(() => selectWorkspace(result.workspace.id))
        .catch(() => undefined);
    });
  };

  const openSettings = (focusWorkspaceId?: string) => {
    openSettingsDialog(bridge, {
      workspaces,
      runtimes: runtimeMap,
      ...(focusWorkspaceId !== undefined ? { focusWorkspaceId } : {}),
      onHostChanged: (restartedWorkspaceId) => {
        syncData()
          .then(() => {
            if (restartedWorkspaceId && restartedWorkspaceId === activeWorkspaceId) {
              return selectWorkspace(restartedWorkspaceId);
            }
            return undefined;
          })
          .catch(() => undefined);
      },
    });
  };

  const switcher = createWorkspaceSwitcher({
    onSelect: (id) => {
      selectWorkspace(id).catch(() => undefined);
    },
    onAddWorkspace: () => {
      handleAddWorkspace().catch(() => undefined);
    },
    onOpenAttach: openAttach,
    onOpenSettings: openSettings,
    onOpenInFolder: (workspace) => {
      bridge.openInFolder(workspace.id).catch(() => undefined);
    },
    onTogglePin: (workspaceId) => {
      bridge
        .togglePinWorkspace(workspaceId)
        .then(() => syncData())
        .catch(() => undefined);
    },
    onRestartHost: (workspaceId) => {
      bridge
        .restartHost(workspaceId)
        .then(() => syncData())
        .then(() => {
          if (activeWorkspaceId === workspaceId) return selectWorkspace(workspaceId);
          return undefined;
        })
        .catch(() => syncData().catch(() => undefined));
    },
    onStopHost: (workspaceId) => {
      bridge
        .stopHost(workspaceId)
        .then(() => syncData())
        .catch(() => undefined);
    },
    onRemoveWorkspace: (workspaceId) => {
      handleRemoveWorkspace(workspaceId).catch(() => undefined);
    },
    onDetachWorkspace: (workspaceId) => {
      handleDetachWorkspace(workspaceId).catch(() => undefined);
    },
  });

  stage.append(attachedBanner, workbenchHost, stateOverlay, dropFiles.overlay);
  shell.append(fallbackSidebar, stage);
  root.replaceChildren(shell);

  bridge.onRuntimeChange((states) => {
    runtimeMap.clear();
    for (const item of states) runtimeMap.set(item.workspaceId, item);
    renderSwitcher();
    handleActiveHostUnavailable();
  });

  bridge.onFocusWorkspace((workspaceId) => {
    if (!initialized) {
      pendingFocusWorkspaceId = workspaceId;
      return;
    }
    if (workspaces.some((item) => item.id === workspaceId)) {
      selectWorkspace(workspaceId).catch(() => undefined);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (document.querySelector("dialog[open]")) return;
    const mod = event.ctrlKey || event.metaKey;
    if (!mod) return;
    const lower = event.key.toLowerCase();

    if (event.shiftKey && lower === "d") {
      event.preventDefault();
      const themeBtn = workbenchHost.querySelector<HTMLButtonElement>(".theme-toggle-button");
      if (themeBtn) themeBtn.click();
      return;
    }
    if (lower === ",") {
      event.preventDefault();
      openSettings(activeWorkspaceId ?? undefined);
      return;
    }
    if (!event.shiftKey && lower === "b") {
      event.preventDefault();
      workbenchHost.querySelector<HTMLButtonElement>('button[aria-label="切换侧边栏"]')?.click();
      return;
    }
    if (!event.shiftKey && lower === "i") {
      event.preventDefault();
      workbenchHost.querySelector<HTMLButtonElement>('button[aria-label="显示或隐藏详情"]')?.click();
      return;
    }
    if (!event.shiftKey && lower === "n") {
      const activeEl = document.activeElement;
      const inEditable =
        activeEl instanceof HTMLInputElement ||
        activeEl instanceof HTMLTextAreaElement ||
        activeEl?.getAttribute("contenteditable") === "true";
      if (!inEditable) {
        event.preventDefault();
        workbenchHost.querySelector<HTMLButtonElement>(".new-button")?.click();
      }
      return;
    }
    if (!event.shiftKey && event.key >= "1" && event.key <= "9") {
      const idx = Number(event.key) - 1;
      const target = workspaces[idx];
      if (target) {
        event.preventDefault();
        selectWorkspace(target.id).catch(() => undefined);
      }
    }
  });

  const bootInitialView = async () => {
    const initial =
      (pendingFocusWorkspaceId ? workspaces.find((item) => item.id === pendingFocusWorkspaceId) : undefined) ??
      workspaces[0];
    pendingFocusWorkspaceId = null;
    if (initial) {
      await selectWorkspace(initial.id);
    } else {
      renderEmptyState();
    }
  };

  await syncData();
  initialized = true;
  const configStatus = bridge.getConfigStatus
    ? await bridge.getConfigStatus().catch(() => ({ exists: true, configPath: "" }))
    : { exists: true, configPath: "" };
  if (!configStatus.exists) {
    dockSwitcherToFallback(workspaces.length > 0);
    stateOverlay.hidden = false;
    stateOverlay.replaceChildren(
      createOnboardingView(bridge, {
        configPath: configStatus.configPath,
        onSaved: () => {
          bootInitialView().catch(() => undefined);
        },
        onSkipAttach: () => openAttach(),
      }),
    );
    return;
  }
  await bootInitialView();
}

startDesktopApp().catch((error: unknown) => {
  const root = document.getElementById("desktop-root");
  if (root) {
    root.textContent = error instanceof Error ? error.message : "桌面客户端初始化失败。";
  }
});

import { UiClient } from "@sortedyuan/ui-client";
import { mountWebUI, type WorkbenchHandle } from "@sortedyuan/web-ui";
import type { DesktopBridgeApi, DesktopWorkspaceEntry, WorkspaceRuntimeSummary } from "../shared/types.js";
import { bindDesktopShortcuts } from "./desktop-shortcuts.js";
import { applySavedThemeEarly, createDesktopUiStorage } from "./desktop-storage.js";
import { createEmptyStateCard, createHostStateCard } from "./desktop-views.js";
import { openAttachDialog, openSettingsDialog } from "./dialogs.js";
import { btn, el } from "./dom.js";
import { createDropFilesController } from "./drop-files.js";
import { extensions } from "./extensions.js";
import { createOnboardingView } from "./onboarding-dialog.js";
import { createWindowControls } from "./window-controls.js";
import { createWorkspaceSwitcher } from "./workspace-switcher.js";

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
  const windowControls = createWindowControls(bridge, bootstrap.platform, bootstrap.windowState);

  const appController = new AbortController();
  let workspaces: readonly DesktopWorkspaceEntry[] = [];
  const runtimeMap = new Map<string, WorkspaceRuntimeSummary>();
  let activeWorkspaceId: string | null = null;
  let workbenchMountedFor: string | null = null;
  let pendingFocusWorkspaceId: string | null = null;
  let initialized = false;
  let openRequestId = 0;
  let activeWorkbench: WorkbenchHandle | null = null;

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
      removeOrDetachWorkspace(activeWorkspaceId, "detach").catch(() => undefined);
    },
    "text-button",
  );
  attachedBanner.append(attachedLabel, detachBannerBtn);

  const workbenchHost = el("div", "workbench-host");
  const stateOverlay = el("div", "desktop-state-overlay");
  stateOverlay.hidden = true;
  stateOverlay.append(windowControls.dragStrip);

  const dropFiles = createDropFilesController(bridge);

  const renderSwitcher = () => {
    switcher.update(workspaces, runtimeMap, activeWorkspaceId);
  };

  const dockSwitcherToFallback = (visible: boolean) => {
    fallbackSidebar.hidden = !visible;
    if (!visible) return;
    if (switcher.root.parentElement !== fallbackBrand) fallbackBrand.replaceChildren(switcher.root);
    if (switcher.footerActions.parentElement !== fallbackFooter) fallbackFooter.append(switcher.footerActions);
    switcher.attachInboxHost(fallbackSidebar);
  };

  const unmountWorkbench = async () => {
    workbenchMountedFor = null;
    dropFiles.bindWorkbench(null);
    if (activeWorkbench) {
      const handle = activeWorkbench;
      activeWorkbench = null;
      await handle.unmount().catch(() => undefined);
    }
    workbenchHost.replaceChildren();
    attachedBanner.hidden = true;
  };

  const renderEmptyState = () => {
    dockSwitcherToFallback(false);
    stateOverlay.hidden = false;
    stateOverlay.replaceChildren(
      windowControls.dragStrip,
      createEmptyStateCard({
        onAddWorkspace: () => {
          handleAddWorkspace().catch(() => undefined);
        },
        onOpenAttach: openAttach,
      }),
    );
  };

  const renderHostState = (workspace: DesktopWorkspaceEntry, kind: "starting" | "error", errorMessage?: string) => {
    dockSwitcherToFallback(workspaces.length > 0);
    fallbackStatus.textContent = kind === "starting" ? "正在启动宿主…" : "宿主未连接";
    stateOverlay.hidden = false;
    stateOverlay.replaceChildren(
      windowControls.dragStrip,
      createHostStateCard({
        workspace,
        kind,
        ...(errorMessage !== undefined ? { errorMessage } : {}),
        onOpenAttach: openAttach,
        onDetachWorkspace: (id) => {
          removeOrDetachWorkspace(id, "detach").catch(() => undefined);
        },
        onRetryStart: (id) => {
          selectWorkspace(id).catch(() => undefined);
        },
        onOpenSettings: (id) => openSettings(id, "hosts"),
        onOpenInFolder: (id) => {
          bridge.openInFolder(id).catch(() => undefined);
        },
      }),
    );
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

    if (runtimeMap.get(workspaceId)?.status !== "running") {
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
    activeWorkbench = mountWebUI(workbenchHost, client, {
      title: workspace.name,
      brand: { name: workspace.name, hostName: "MaybeCode" },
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
    switcher.attachInboxHost(activeWorkbench.getSidebarElement());
    dropFiles.bindWorkbench(workbenchHost);
  };

  const handleAddWorkspace = async () => {
    const dir = await bridge.pickDirectory();
    if (!dir) return;
    const entry = await bridge.addWorkspace(dir);
    await syncData();
    await selectWorkspace(entry.id);
  };

  const removeOrDetachWorkspace = async (workspaceId: string, action: "remove" | "detach") => {
    if (activeWorkspaceId === workspaceId) openRequestId += 1;
    await (action === "remove" ? bridge.removeWorkspace(workspaceId) : bridge.detachWorkspace(workspaceId));
    await syncData();
    if (activeWorkspaceId !== workspaceId) return;
    openRequestId += 1;
    activeWorkspaceId = workspaces[0]?.id ?? null;
    if (activeWorkspaceId) {
      await selectWorkspace(activeWorkspaceId);
    } else {
      bridge.setActiveWorkspace(null).catch(() => undefined);
      await unmountWorkbench();
      renderEmptyState();
    }
  };

  const openAttach = () => {
    openAttachDialog(bridge, (result) => {
      syncData()
        .then(() => selectWorkspace(result.workspace.id))
        .catch(() => undefined);
    });
  };

  const openSettings = (focusWorkspaceId?: string, initialTab?: "general" | "hosts") => {
    openSettingsDialog(bridge, {
      workspaces,
      runtimes: runtimeMap,
      ...(focusWorkspaceId !== undefined ? { focusWorkspaceId } : {}),
      ...(initialTab !== undefined ? { initialTab } : {}),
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
        .then(() => (activeWorkspaceId === workspaceId ? selectWorkspace(workspaceId) : undefined))
        .catch(() => syncData().catch(() => undefined));
    },
    onStopHost: (workspaceId) => {
      bridge
        .stopHost(workspaceId)
        .then(() => syncData())
        .catch(() => undefined);
    },
    onRemoveWorkspace: (workspaceId) => {
      removeOrDetachWorkspace(workspaceId, "remove").catch(() => undefined);
    },
    onDetachWorkspace: (workspaceId) => {
      removeOrDetachWorkspace(workspaceId, "detach").catch(() => undefined);
    },
  });

  stage.append(attachedBanner, workbenchHost, stateOverlay, dropFiles.overlay);
  shell.append(fallbackSidebar, stage);
  if (windowControls.root) root.replaceChildren(shell, windowControls.root);
  else root.replaceChildren(shell);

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

  bindDesktopShortcuts({
    getWorkbench: () => activeWorkbench,
    getWorkspaces: () => workspaces,
    getActiveWorkspaceId: () => activeWorkspaceId,
    onOpenSettings: openSettings,
    onSelectWorkspace: (id) => {
      selectWorkspace(id).catch(() => undefined);
    },
    signal: appController.signal,
  });

  window.addEventListener(
    "beforeunload",
    () => {
      appController.abort();
      windowControls.dispose();
      switcher.dispose();
      dropFiles.dispose();
    },
    { once: true },
  );

  const bootInitialView = async () => {
    const initial =
      (pendingFocusWorkspaceId ? workspaces.find((item) => item.id === pendingFocusWorkspaceId) : undefined) ??
      workspaces[0];
    pendingFocusWorkspaceId = null;
    if (initial) await selectWorkspace(initial.id);
    else renderEmptyState();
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
      windowControls.dragStrip,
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

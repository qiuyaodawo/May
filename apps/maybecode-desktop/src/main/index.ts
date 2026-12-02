import { app, dialog } from "electron";
import { AttachManager } from "./attach-manager.js";
import { startDesktopAssetServer, type DesktopAssetServer } from "./asset-server.js";
import { resolveDesktopDataDir } from "./data-dir.js";
import { HostSupervisor, defaultMaybeCodeBinary } from "./host-supervisor.js";
import {
  combinedRuntimeStates,
  combinedWorkspaces,
  registerDesktopIpcHandlers,
  showDesktopNotification,
} from "./ipc-handlers.js";
import { RuntimeMonitor } from "./runtime-monitor.js";
import { createDesktopWindowManager, type DesktopWindowManager } from "./window-manager.js";
import { WorkspaceRegistry } from "./workspace-registry.js";

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  app.quit();
} else {
  let windowManager: DesktopWindowManager | undefined;
  let supervisor: HostSupervisor | undefined;
  let attachManager: AttachManager | undefined;
  let monitor: RuntimeMonitor | undefined;
  let assetServer: DesktopAssetServer | undefined;
  let registry: WorkspaceRegistry | undefined;
  let activeWorkspaceId: string | null = null;
  let cleanupStarted = false;

  app.on("second-instance", () => {
    windowManager?.createOrFocus();
  });

  app.on("window-all-closed", () => {
    if (process.platform === "darwin") return;
    if (registry?.getPreferences().closeToTray) return;
    app.quit();
  });

  app.on("activate", () => {
    windowManager?.createOrFocus();
  });

  app.on("before-quit", (event) => {
    windowManager?.markQuitting();
    if (cleanupStarted) return;
    cleanupStarted = true;
    event.preventDefault();
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const shutdownWork = Promise.resolve().then(async () => {
      windowManager?.destroyTray();
      await monitor?.stopAll();
      attachManager?.clear();
      await supervisor?.stopAll();
      await assetServer?.close();
    });
    const deadline = new Promise<void>((resolveDeadline) => {
      deadlineTimer = setTimeout(resolveDeadline, 8_000);
    });
    Promise.race([shutdownWork, deadline])
      .catch(() => undefined)
      .finally(() => {
        if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
        app.exit(0);
      });
  });

  app
    .whenReady()
    .then(async () => {
      const dataDir = resolveDesktopDataDir({ isPackaged: app.isPackaged });
      try {
        registry = await WorkspaceRegistry.open(dataDir);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error("Failed to open desktop workspace registry:", message);
        dialog.showErrorBox("MaybeCode 桌面配置读取失败", message);
        app.exit(1);
        return;
      }

      attachManager = new AttachManager();
      const resolveTarget = (workspaceId: string) =>
        supervisor?.getTarget(workspaceId) ?? attachManager?.getTarget(workspaceId);

      const broadcast = () => {
        if (!windowManager || !supervisor || !attachManager || !monitor) return;
        windowManager.broadcastRuntimeStates(combinedRuntimeStates({ supervisor, attachManager, monitor }));
      };

      const syncAndBroadcast = () => {
        if (registry && attachManager && monitor) {
          monitor.sync(combinedWorkspaces({ registry, attachManager }), resolveTarget);
        }
        broadcast();
      };

      monitor = new RuntimeMonitor({
        onMetaChange: () => broadcast(),
        shouldNotify: (workspaceId) => {
          const win = windowManager?.getWindow();
          if (!win || !win.isFocused()) return true;
          return workspaceId !== activeWorkspaceId;
        },
        onNotify: (payload) => {
          if (windowManager) showDesktopNotification(windowManager, payload);
        },
      });

      supervisor = new HostSupervisor({
        resolveBinary: () => registry?.getPreferences().maybecodeBin || defaultMaybeCodeBinary(),
        maxActiveHosts: () => registry?.getPreferences().maxActiveHosts ?? 4,
        onStateChange: () => syncAndBroadcast(),
      });

      assetServer = await startDesktopAssetServer({ resolveTarget });

      windowManager = createDesktopWindowManager({
        assetOrigin: assetServer.url,
        registry,
      });

      registerDesktopIpcHandlers({
        assetOrigin: assetServer.url,
        sessionToken: assetServer.sessionToken,
        registry,
        supervisor,
        attachManager,
        monitor,
        windowManager,
        setActiveWorkspace: (workspaceId) => {
          activeWorkspaceId = workspaceId;
        },
        syncAndBroadcast,
      });

      windowManager.createOrFocus();
    })
    .catch((error: unknown) => {
      console.error("Failed to start MaybeCode Desktop:", error);
      app.exit(1);
    });
}

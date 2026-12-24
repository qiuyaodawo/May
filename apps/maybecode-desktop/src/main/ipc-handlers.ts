import { Notification, dialog, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import { stat } from "node:fs/promises";
import type {
  DesktopNotificationPayload,
  DesktopOnboardingConfigInput,
  DesktopWorkspaceEntry,
  EditableDesktopPreferencesPatch,
  WorkspaceRuntimeSummary,
} from "../shared/types.js";
import type { AttachManager } from "./attach-manager.js";
import { checkMayConfigStatus, saveInitialMayConfig } from "./config-setup.js";
import type { HostSupervisor } from "./host-supervisor.js";
import { resolveSafeDroppedPaths } from "./path-guard.js";
import type { RuntimeMonitor } from "./runtime-monitor.js";
import type { DesktopWindowManager } from "./window-manager.js";
import type { WorkspaceRegistry } from "./workspace-registry.js";

export interface DesktopIpcContext {
  readonly assetOrigin: string;
  readonly sessionToken: string;
  readonly registry: WorkspaceRegistry;
  readonly supervisor: HostSupervisor;
  readonly attachManager: AttachManager;
  readonly monitor: RuntimeMonitor;
  readonly windowManager: DesktopWindowManager;
  readonly setActiveWorkspace: (workspaceId: string | null) => void;
  readonly syncAndBroadcast: () => void;
}

function assertTrustedSender(event: IpcMainInvokeEvent, expectedOrigin: string): void {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("Untrusted IPC sender frame");
  }
  const frameUrl = event.senderFrame.url;
  try {
    if (new URL(frameUrl).origin === expectedOrigin) return;
  } catch {
    // Fall through to error.
  }
  throw new Error("Untrusted IPC sender origin");
}

function expectString(value: unknown, label: string, maxLength = 4096): string {
  if (typeof value !== "string") throw new Error(`${label} 必须是字符串。`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) throw new Error(`${label} 无效或超出长度限制。`);
  return trimmed;
}

export function combinedWorkspaces(ctx: {
  readonly registry: WorkspaceRegistry;
  readonly attachManager: AttachManager;
}): readonly DesktopWorkspaceEntry[] {
  return [...ctx.registry.listManaged(), ...ctx.attachManager.listEntries()];
}

export function combinedRuntimeStates(ctx: {
  readonly supervisor: HostSupervisor;
  readonly attachManager: AttachManager;
  readonly monitor: RuntimeMonitor;
}): readonly WorkspaceRuntimeSummary[] {
  const base = [...ctx.supervisor.listSummaries(), ...ctx.attachManager.listSummaries()];
  return base.map((item) => {
    const meta = ctx.monitor.getMeta(item.workspaceId);
    if (!meta || item.status !== "running") return item;
    if (meta.disconnected) {
      return {
        ...item,
        status: "error",
        activeRun: false,
        pendingApprovals: 0,
        error: meta.error ?? "与工作区宿主断开连接。",
      };
    }
    return {
      ...item,
      activeRun: meta.activeRun,
      pendingApprovals: meta.pendingApprovals,
    };
  });
}

export function showDesktopNotification(
  windowManager: DesktopWindowManager,
  payload: DesktopNotificationPayload,
): void {
  if (!Notification.isSupported()) return;
  const notification = new Notification({
    title: payload.title.slice(0, 120),
    body: payload.body.slice(0, 300),
  });
  if (payload.workspaceId) {
    const targetId = payload.workspaceId;
    notification.on("click", () => windowManager.focusWorkspace(targetId));
  }
  notification.show();
}

export function registerDesktopIpcHandlers(ctx: DesktopIpcContext): void {
  const handle = <T>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<T> | T) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, ...args) => {
      assertTrustedSender(event, ctx.assetOrigin);
      return fn(event, ...args);
    });
  };

  handle("desktop:bootstrap", () => ({
    sessionToken: ctx.sessionToken,
    platform: process.platform,
    uiState: ctx.registry.getUiState(),
    windowState: ctx.windowManager.getWindowState(),
  }));

  handle("desktop:workspaces:list", () => combinedWorkspaces(ctx));

  handle("desktop:runtime:list", () => combinedRuntimeStates(ctx));

  handle("desktop:workspaces:pickDirectory", async () => {
    const win = ctx.windowManager.getWindow();
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: "选择 MaybeCode 工作区目录",
          properties: ["openDirectory", "createDirectory"],
        })
      : await dialog.showOpenDialog({
          title: "选择 MaybeCode 工作区目录",
          properties: ["openDirectory", "createDirectory"],
        });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0] ?? null;
  });

  handle("desktop:workspaces:add", async (_event, directoryPath) => {
    const dir = expectString(directoryPath, "工作区路径");
    return ctx.registry.addManaged(dir);
  });

  handle("desktop:workspaces:remove", async (_event, workspaceId) => {
    const id = expectString(workspaceId, "工作区 ID", 128);
    await ctx.supervisor.stop(id);
    const removed = await ctx.registry.removeManaged(id);
    ctx.syncAndBroadcast();
    return removed;
  });

  handle("desktop:workspaces:togglePin", async (_event, workspaceId) => {
    const id = expectString(workspaceId, "工作区 ID", 128);
    return ctx.registry.togglePin(id);
  });

  handle("desktop:workspaces:open", async (_event, workspaceId) => {
    const id = expectString(workspaceId, "工作区 ID", 128);
    ctx.setActiveWorkspace(id);
    const attached = ctx.attachManager.listSummaries().find((item) => item.workspaceId === id);
    if (attached) {
      ctx.syncAndBroadcast();
      return attached;
    }
    const workspace = await ctx.registry.touchManaged(id);
    if (!workspace) throw new Error("未找到对应的本地工作区。");
    const summary = await ctx.supervisor.ensureStarted(workspace);
    ctx.syncAndBroadcast();
    return summary;
  });

  handle("desktop:workspaces:setActive", (_event, workspaceId) => {
    if (workspaceId === null) {
      ctx.setActiveWorkspace(null);
      return;
    }
    const id = expectString(workspaceId, "工作区 ID", 128);
    ctx.setActiveWorkspace(id);
  });

  handle("desktop:host:stop", async (_event, workspaceId) => {
    const id = expectString(workspaceId, "工作区 ID", 128);
    await ctx.supervisor.stop(id);
    ctx.syncAndBroadcast();
  });

  handle("desktop:host:restart", async (_event, workspaceId) => {
    const id = expectString(workspaceId, "工作区 ID", 128);
    const workspace = ctx.registry.getManaged(id);
    if (!workspace) throw new Error("仅可重启桌面端托管的本地工作区宿主。");
    const summary = await ctx.supervisor.restart(workspace);
    ctx.syncAndBroadcast();
    return summary;
  });

  handle("desktop:host:readLogs", (_event, workspaceId) => {
    const id = expectString(workspaceId, "工作区 ID", 128);
    return ctx.supervisor.readLogs(id);
  });

  handle("desktop:attach:loginUrl", async (_event, loginUrl) => {
    const url = expectString(loginUrl, "连接链接");
    const result = await ctx.attachManager.attachLoginUrl(url);
    ctx.syncAndBroadcast();
    return result;
  });

  handle("desktop:attach:withToken", async (_event, baseUrl, token) => {
    const url = expectString(baseUrl, "本地服务地址");
    const secret = expectString(token, "控制令牌", 512);
    const result = await ctx.attachManager.attachWithToken(url, secret);
    ctx.syncAndBroadcast();
    return result;
  });

  handle("desktop:attach:detach", (_event, workspaceId) => {
    const id = expectString(workspaceId, "工作区 ID", 128);
    ctx.attachManager.detach(id);
    ctx.syncAndBroadcast();
  });

  handle("desktop:prefs:get", () => ctx.registry.getPreferences());

  handle("desktop:prefs:set", async (_event, rawPatch) => {
    if (!rawPatch || typeof rawPatch !== "object" || Array.isArray(rawPatch)) {
      throw new Error("无效的设置项。");
    }
    const candidate = rawPatch as Record<string, unknown>;
    const patch: { maxActiveHosts?: number; closeToTray?: boolean } = {};
    if (typeof candidate.maxActiveHosts === "number") patch.maxActiveHosts = candidate.maxActiveHosts;
    if (typeof candidate.closeToTray === "boolean") patch.closeToTray = candidate.closeToTray;
    return ctx.registry.updatePreferences(patch as EditableDesktopPreferencesPatch);
  });

  handle("desktop:prefs:pickBinary", async () => {
    const win = ctx.windowManager.getWindow();
    const dialogOptions: Electron.OpenDialogOptions = {
      title: "选择 MaybeCode 可执行文件或入口脚本",
      properties: ["openFile"],
    };
    const result = win ? await dialog.showOpenDialog(win, dialogOptions) : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled || result.filePaths.length === 0) {
      return ctx.registry.getPreferences();
    }
    const chosen = result.filePaths[0];
    return ctx.registry.setMaybeCodeBinary(chosen);
  });

  handle("desktop:prefs:clearBinary", async () => {
    return ctx.registry.setMaybeCodeBinary(undefined);
  });

  handle("desktop:uiState:set", async (_event, rawKey, rawValue) => {
    const key = expectString(rawKey, "状态键", 128);
    if (typeof rawValue !== "string" || rawValue.length > 512) {
      throw new Error("界面状态值无效或超出长度限制。");
    }
    await ctx.registry.setUiState(key, rawValue);
  });

  handle("desktop:native:openInFolder", async (_event, workspaceId) => {
    const id = expectString(workspaceId, "工作区 ID", 128);
    const workspace = ctx.registry.getManaged(id);
    if (!workspace) throw new Error("仅可打开已托管的本地工作区文件夹。");
    const info = await stat(workspace.path);
    if (!info.isDirectory()) throw new Error("工作区目录不存在。");
    shell.showItemInFolder(workspace.path);
  });

  handle("desktop:native:resolveDroppedPaths", async (_event, rawPaths) => {
    if (!Array.isArray(rawPaths)) {
      throw new Error("拖入文件列表无效。");
    }
    return resolveSafeDroppedPaths(rawPaths);
  });

  handle("desktop:native:notify", (_event, rawPayload) => {
    if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) return;
    const payload = rawPayload as Partial<DesktopNotificationPayload>;
    if (typeof payload.title !== "string" || typeof payload.body !== "string") return;
    showDesktopNotification(ctx.windowManager, {
      workspaceId: typeof payload.workspaceId === "string" ? payload.workspaceId : "",
      title: payload.title,
      body: payload.body,
    });
  });

  handle("desktop:config:status", () => checkMayConfigStatus());

  handle("desktop:config:saveInitial", async (_event, rawInput) => {
    if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
      throw new Error("无效的初始化配置。");
    }
    const input = rawInput as Partial<DesktopOnboardingConfigInput>;
    return saveInitialMayConfig({
      adapter: expectString(input.adapter, "模型适配器", 64) as DesktopOnboardingConfigInput["adapter"],
      baseURL: expectString(input.baseURL, "API 地址", 512),
      model: expectString(input.model, "模型 ID", 160),
      credentialMode: input.credentialMode === "key" ? "key" : "env",
      ...(typeof input.apiKeyEnv === "string" ? { apiKeyEnv: input.apiKeyEnv } : {}),
      ...(typeof input.apiKey === "string" ? { apiKey: input.apiKey } : {}),
      ...(typeof input.profileName === "string" ? { profileName: input.profileName } : {}),
    });
  });

  handle("desktop:window:action", (_event, rawAction) => {
    const win = ctx.windowManager.getWindow();
    if (!win) return;
    if (rawAction === "minimize") win.minimize();
    else if (rawAction === "maximize") {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    } else if (rawAction === "close") {
      win.close();
    }
  });
}

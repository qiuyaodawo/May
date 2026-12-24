import { BrowserWindow, Menu, Tray, app, nativeImage, nativeTheme, screen, shell } from "electron";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DesktopWindowBounds, DesktopWindowState } from "../shared/types.js";
import { createTrayIconPng } from "./tray-icon.js";
import type { WorkspaceRegistry } from "./workspace-registry.js";

export interface DesktopWindowManager {
  createOrFocus(): BrowserWindow;
  getWindow(): BrowserWindow | null;
  getWindowState(): DesktopWindowState;
  focusWorkspace(workspaceId: string): void;
  broadcastRuntimeStates(states: unknown): void;
  markQuitting(): void;
  destroyTray(): void;
}

function isExternalHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function isSameAssetOrigin(rawUrl: string, assetOrigin: string): boolean {
  try {
    return new URL(rawUrl).origin === assetOrigin;
  } catch {
    return false;
  }
}

function clampBoundsToScreen(bounds: DesktopWindowBounds): DesktopWindowBounds {
  const primary = screen.getPrimaryDisplay().workArea;
  const width = Math.max(760, Math.min(bounds.width, primary.width));
  const height = Math.max(540, Math.min(bounds.height, primary.height));
  if (bounds.x === undefined || bounds.y === undefined) {
    return { width, height, ...(bounds.maximized ? { maximized: true } : {}) };
  }
  const displays = screen.getAllDisplays();
  const visible = displays.some((display) => {
    const area = display.workArea;
    return (
      bounds.x !== undefined &&
      bounds.y !== undefined &&
      bounds.x < area.x + area.width - 80 &&
      bounds.x + width > area.x + 80 &&
      bounds.y < area.y + area.height - 80 &&
      bounds.y + height > area.y + 80
    );
  });
  if (!visible) {
    return { width, height, ...(bounds.maximized ? { maximized: true } : {}) };
  }
  return {
    x: bounds.x,
    y: bounds.y,
    width,
    height,
    ...(bounds.maximized ? { maximized: true } : {}),
  };
}

function createTrayIcon(): Electron.NativeImage {
  const isDarwin = process.platform === "darwin";
  const image = nativeImage.createFromBuffer(createTrayIconPng({ size: 16, template: isDarwin }), {
    width: 16,
    height: 16,
    scaleFactor: 1,
  });
  image.addRepresentation({
    scaleFactor: 2,
    width: 32,
    height: 32,
    buffer: createTrayIconPng({ size: 32, template: isDarwin }),
  });
  if (isDarwin) {
    image.setTemplateImage(true);
  }
  return image;
}

function readWindowState(win: BrowserWindow | null): DesktopWindowState {
  if (!win || win.isDestroyed()) {
    return { maximized: false, focused: false, fullScreen: false };
  }
  return {
    maximized: win.isMaximized(),
    focused: win.isFocused(),
    fullScreen: win.isFullScreen(),
  };
}

function broadcastWindowState(win: BrowserWindow): void {
  if (win.isDestroyed() || win.webContents.isDestroyed()) return;
  win.webContents.send("desktop:window-state", readWindowState(win));
}

export function createDesktopWindowManager(options: {
  readonly assetOrigin: string;
  readonly registry: WorkspaceRegistry;
}): DesktopWindowManager {
  const here = dirname(fileURLToPath(import.meta.url));
  const preloadPath = resolve(here, "../../preload.cjs");
  let mainWindow: BrowserWindow | null = null;
  let tray: Tray | null = null;
  let quitting = false;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingFocusWorkspaceId: string | null = null;
  let pendingFocusWindow: BrowserWindow | null = null;
  let pendingFocusListener: (() => void) | null = null;

  const clearPendingFocus = () => {
    if (pendingFocusWindow && pendingFocusListener && !pendingFocusWindow.isDestroyed()) {
      pendingFocusWindow.webContents.removeListener("did-finish-load", pendingFocusListener);
    }
    pendingFocusWorkspaceId = null;
    pendingFocusWindow = null;
    pendingFocusListener = null;
  };

  const scheduleBoundsSave = (win: BrowserWindow) => {
    if (win.isDestroyed() || win.isMinimized()) return;
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      if (win.isDestroyed() || win.isMinimized()) return;
      const maximized = win.isMaximized();
      const raw = maximized ? win.getNormalBounds() : win.getBounds();
      if (!Number.isFinite(raw.width) || !Number.isFinite(raw.height) || raw.width < 480 || raw.height < 420) {
        return;
      }
      options.registry
        .saveWindowBounds({
          x: raw.x,
          y: raw.y,
          width: raw.width,
          height: raw.height,
          ...(maximized ? { maximized: true } : {}),
        })
        .catch(() => undefined);
    }, 250);
  };

  const ensureTray = () => {
    if (tray) return;
    tray = new Tray(createTrayIcon());
    tray.setToolTip("MaybeCode");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "打开 MaybeCode", click: () => manager.createOrFocus() },
        { type: "separator" },
        {
          label: "退出",
          click: () => {
            quitting = true;
            app.quit();
          },
        },
      ]),
    );
    tray.on("click", () => manager.createOrFocus());
  };

  const manager: DesktopWindowManager = {
    createOrFocus() {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        return mainWindow;
      }

      const bounds = clampBoundsToScreen(options.registry.getWindowBounds());
      const isDarwin = process.platform === "darwin";
      const win = new BrowserWindow({
        width: bounds.width,
        height: bounds.height,
        ...(bounds.x !== undefined && bounds.y !== undefined ? { x: bounds.x, y: bounds.y } : {}),
        minWidth: 760,
        minHeight: 540,
        show: false,
        autoHideMenuBar: true,
        title: "MaybeCode",
        backgroundColor: nativeTheme.shouldUseDarkColors ? "#1b1b1e" : "#ffffff",
        ...(isDarwin
          ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 14, y: 15 } }
          : { frame: false, titleBarStyle: "hidden" as const, roundedCorners: true }),
        webPreferences: {
          preload: preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          spellcheck: false,
        },
      });

      mainWindow = win;
      if (bounds.maximized) win.maximize();

      win.once("ready-to-show", () => {
        if (!win.isDestroyed()) win.show();
      });

      win.webContents.setWindowOpenHandler(({ url }) => {
        if (isExternalHttpUrl(url)) {
          shell.openExternal(url).catch(() => undefined);
        }
        return { action: "deny" };
      });

      const guardNavigation = (event: Electron.Event, url: string) => {
        if (isSameAssetOrigin(url, options.assetOrigin)) return;
        event.preventDefault();
        if (isExternalHttpUrl(url)) {
          shell.openExternal(url).catch(() => undefined);
        }
      };

      win.webContents.on("will-navigate", guardNavigation);
      win.webContents.on("will-redirect", guardNavigation);

      win.on("resize", () => scheduleBoundsSave(win));
      win.on("move", () => scheduleBoundsSave(win));
      win.on("maximize", () => {
        scheduleBoundsSave(win);
        broadcastWindowState(win);
      });
      win.on("unmaximize", () => {
        scheduleBoundsSave(win);
        broadcastWindowState(win);
      });
      win.on("enter-full-screen", () => broadcastWindowState(win));
      win.on("leave-full-screen", () => broadcastWindowState(win));
      win.on("focus", () => broadcastWindowState(win));
      win.on("blur", () => broadcastWindowState(win));
      win.webContents.on("did-finish-load", () => broadcastWindowState(win));

      win.on("close", (event) => {
        if (!win.isMinimized()) {
          scheduleBoundsSave(win);
        }
        if (!quitting && options.registry.getPreferences().closeToTray) {
          event.preventDefault();
          ensureTray();
          win.hide();
        }
      });

      win.on("closed", () => {
        if (saveTimer !== undefined) {
          clearTimeout(saveTimer);
          saveTimer = undefined;
        }
        clearPendingFocus();
        if (mainWindow === win) mainWindow = null;
      });

      win.loadURL(options.assetOrigin).catch(() => undefined);
      return win;
    },

    getWindow() {
      return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    },

    getWindowState() {
      return readWindowState(mainWindow);
    },

    focusWorkspace(workspaceId: string) {
      const win = manager.createOrFocus();
      if (win.webContents.isDestroyed()) return;
      clearPendingFocus();
      if (!win.webContents.isLoading()) {
        win.webContents.send("desktop:focus-workspace", workspaceId);
        return;
      }
      pendingFocusWorkspaceId = workspaceId;
      pendingFocusWindow = win;
      pendingFocusListener = () => {
        const targetId = pendingFocusWorkspaceId;
        clearPendingFocus();
        if (targetId && !win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send("desktop:focus-workspace", targetId);
        }
      };
      win.webContents.once("did-finish-load", pendingFocusListener);
    },

    broadcastRuntimeStates(states: unknown) {
      const win = manager.getWindow();
      if (win && !win.webContents.isDestroyed()) {
        win.webContents.send("desktop:runtime-change", states);
      }
    },

    markQuitting() {
      quitting = true;
    },

    destroyTray() {
      if (tray) {
        tray.destroy();
        tray = null;
      }
    },
  };

  return manager;
}

import { BrowserWindow, Menu, Tray, app, nativeImage, nativeTheme, screen, shell } from "electron";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DesktopWindowBounds } from "../shared/types.js";
import type { WorkspaceRegistry } from "./workspace-registry.js";

export interface DesktopWindowManager {
  createOrFocus(): BrowserWindow;
  getWindow(): BrowserWindow | null;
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
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">' +
    '<rect width="16" height="16" rx="4" fill="#4f46e5"/>' +
    '<text x="8" y="12" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="700" fill="#ffffff">M</text>' +
    "</svg>";
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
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

  const scheduleBoundsSave = (win: BrowserWindow) => {
    if (win.isDestroyed()) return;
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      if (win.isDestroyed()) return;
      const maximized = win.isMaximized();
      const raw = maximized ? win.getNormalBounds() : win.getBounds();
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
      const win = new BrowserWindow({
        width: bounds.width,
        height: bounds.height,
        ...(bounds.x !== undefined && bounds.y !== undefined ? { x: bounds.x, y: bounds.y } : {}),
        minWidth: 760,
        minHeight: 540,
        show: false,
        autoHideMenuBar: true,
        title: "MaybeCode",
        backgroundColor: nativeTheme.shouldUseDarkColors ? "#101218" : "#f6f7fa",
        ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const } : {}),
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

      win.webContents.on("will-navigate", (event, url) => {
        if (url === options.assetOrigin || url.startsWith(`${options.assetOrigin}/`)) return;
        event.preventDefault();
        if (isExternalHttpUrl(url)) {
          shell.openExternal(url).catch(() => undefined);
        }
      });

      win.on("resize", () => scheduleBoundsSave(win));
      win.on("move", () => scheduleBoundsSave(win));
      win.on("maximize", () => scheduleBoundsSave(win));
      win.on("unmaximize", () => scheduleBoundsSave(win));

      win.on("close", (event) => {
        scheduleBoundsSave(win);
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
        if (mainWindow === win) mainWindow = null;
      });

      win.loadURL(options.assetOrigin).catch(() => undefined);
      return win;
    },

    getWindow() {
      return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    },

    focusWorkspace(workspaceId: string) {
      const win = manager.createOrFocus();
      if (!win.webContents.isLoading()) {
        win.webContents.send("desktop:focus-workspace", workspaceId);
      }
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

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createTestDirectory, until } from "@sortedyuan/test-support";
import { AgentWorkspace, defineAgent } from "@sortedyuan/may";
import { InMemorySessionCatalog, InMemorySessionStore } from "@sortedyuan/may/session";
import { ApplicationUiHost } from "@sortedyuan/ui-client/application";
import { startUiServer } from "@sortedyuan/ui-client/server";
import { startDesktopAssetServer } from "../../dist/main/asset-server.js";

async function startStubHost(title, workspacePath) {
  const store = new InMemorySessionStore();
  const definition = defineAgent({
    model: {
      async *stream() {
        yield { type: "response.completed", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } };
      },
    },
    permissionPolicy: () => "allow",
    sessionHistory: false,
    requestRecording: "off",
  });
  const app = await AgentWorkspace.open({
    workspace: workspacePath,
    store,
    catalog: new InMemorySessionCatalog(),
    openApplication: (selection) => definition.open({ ...selection, store }),
  });
  const host = new ApplicationUiHost(app, {
    product: { id: "maybecode", title, subtitle: "", resourceKind: "session", suggestions: [] },
  });
  const token = `desktop-titlebar-token-${title.replace(/\W+/gu, "")}-0123456789`;
  const server = await startUiServer({ host, token, port: 0, assets: new Map(), close: () => host.close() });
  return { host, server, token };
}

async function assertNoControlsOverlap(page, actionSelector, label) {
  const overlap = await page.evaluate((sel) => {
    const controls = document.querySelector(".desktop-window-controls")?.getBoundingClientRect();
    const actions = document.querySelector(sel)?.getBoundingClientRect();
    if (!controls || !actions) return { missing: true, controls: Boolean(controls), actions: Boolean(actions) };
    const overlapsX = actions.right > controls.left - 4;
    const overlapsY = actions.bottom > controls.top && actions.top < controls.bottom;
    return {
      missing: false,
      overlaps: overlapsX && overlapsY,
      actionsRight: actions.right,
      controlsLeft: controls.left,
    };
  }, actionSelector);
  assert.equal(overlap.missing, false, `${label}: expected both elements to exist`);
  assert.equal(
    overlap.overlaps,
    false,
    `${label}: actions right (${overlap.actionsRight}) must stay clear of window controls left (${overlap.controlsLeft})`,
  );
}

test(
  "Custom window controls avoid overlapping topbar, details header, attached banner, and narrow layouts while syncing window state",
  { timeout: 60_000 },
  async (t) => {
    const root = await createTestDirectory(t, "maybecode-desktop/titlebar");
    const wsDir = join(root, "ws-one");
    await mkdir(wsDir, { recursive: true });
    const stub = await startStubHost("ws-one", wsDir);
    t.after(() => stub.server.close());

    const assetServer = await startDesktopAssetServer({
      resolveTarget: (id) =>
        id === "ws-1"
          ? { workspaceId: "ws-1", url: stub.server.url, token: stub.token, hostId: stub.host.hostId }
          : undefined,
    });
    const browser = await chromium.launch({ headless: true });
    t.after(async () => {
      await browser.close();
      await assetServer.close();
    });

    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const workspaces = [{ id: "ws-1", name: "ws-one", path: wsDir, kind: "attached", createdAt: 1, lastOpenedAt: 10 }];
    await page.addInitScript(
      ({ sessionToken, initialWorkspaces }) => {
        let listener = null;
        window.__windowActions = [];
        window.__emitWindowState = (state) => listener?.(state);
        const runtimes = [{ workspaceId: "ws-1", status: "running", proxyPath: "/hosts/ws-1" }];
        window.maybecodeDesktop = {
          platform: "win32",
          bootstrap: async () => ({
            sessionToken,
            platform: "win32",
            uiState: {},
            windowState: { maximized: false, focused: true, fullScreen: false },
          }),
          listWorkspaces: async () => initialWorkspaces,
          listRuntimeStates: async () => runtimes,
          pickDirectory: async () => null,
          addWorkspace: async () => initialWorkspaces[0],
          removeWorkspace: async () => true,
          togglePinWorkspace: async () => null,
          openWorkspace: async () => runtimes[0],
          setActiveWorkspace: async () => {},
          stopHost: async () => {},
          restartHost: async () => runtimes[0],
          readHostLogs: async () => [],
          attachLoginUrl: async () => {
            throw new Error("not used");
          },
          attachWithToken: async () => {
            throw new Error("not used");
          },
          detachWorkspace: async () => {},
          getPreferences: async () => ({ maxActiveHosts: 4, closeToTray: false }),
          setPreferences: async (patch) => ({ maxActiveHosts: 4, closeToTray: false, ...patch }),
          pickMaybeCodeBinary: async () => ({ maxActiveHosts: 4, closeToTray: false }),
          clearMaybeCodeBinary: async () => ({ maxActiveHosts: 4, closeToTray: false }),
          setUiState: async () => {},
          openInFolder: async () => {},
          resolveDroppedPaths: async () => [],
          notify: async () => {},
          windowAction: async (action) => {
            window.__windowActions.push(action);
          },
          onWindowStateChange: (cb) => {
            listener = cb;
            return () => {
              if (listener === cb) listener = null;
            };
          },
          onRuntimeChange: () => () => {},
          onFocusWorkspace: () => () => {},
          getPathForFile: () => "",
        };
      },
      { sessionToken: assetServer.sessionToken, initialWorkspaces: workspaces },
    );

    await page.goto(assetServer.url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".desktop-window-controls .desktop-win-close");
    await page.waitForSelector(".attached-banner:not([hidden]) button");
    await assertNoControlsOverlap(page, ".attached-banner button", "attached banner button");

    await page.keyboard.press("Control+i");
    await page.waitForSelector(".workbench.details-open .details-header");
    await page.setViewportSize({ width: 960, height: 700 });
    await assertNoControlsOverlap(page, ".details-header .details-header-actions", "narrow overlay details header");
    await page.keyboard.press("Control+i");
    await page.waitForSelector(".workbench:not(.details-open)");

    await page.locator(".desktop-win-minimize").click();
    await page.locator(".desktop-win-maximize").click();
    await page.locator(".desktop-win-close").click();
    assert.deepEqual(await page.evaluate(() => window.__windowActions), ["minimize", "maximize", "close"]);

    await page.evaluate(() => window.__emitWindowState({ maximized: true, focused: false, fullScreen: false }));
    await until(t, async () => (await page.locator(".desktop-win-maximize").getAttribute("aria-label")) === "还原窗口");
    assert.equal(await page.evaluate(() => document.documentElement.dataset.windowFocused), "false");
    assert.equal(await page.locator(".desktop-win-maximize svg path").count(), 1);

    await page.evaluate(() => window.__emitWindowState({ maximized: false, focused: true, fullScreen: true }));
    await until(t, async () => await page.locator(".desktop-window-controls").isHidden());
    assert.equal(await page.evaluate(() => document.documentElement.dataset.windowFullscreen), "true");

    await page.evaluate(() => window.__emitWindowState({ maximized: false, focused: true, fullScreen: false }));
    await until(t, async () => await page.locator(".desktop-window-controls").isVisible());

    assert.deepEqual(pageErrors, []);
  },
);

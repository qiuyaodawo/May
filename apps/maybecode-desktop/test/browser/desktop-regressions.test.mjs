import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createTestDirectory, until } from "@sortedyuan/test-support";
import { AgentWorkspace, defineAgent } from "@sortedyuan/may";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { InMemorySessionCatalog } from "@sortedyuan/may/session";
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
  const token = `desktop-reg-token-${title.replace(/\W+/gu, "")}-0123456789abcdef`;
  const server = await startUiServer({ host, token, port: 0, assets: new Map(), close: () => host.close() });
  return { host, server, token };
}

test(
  "Desktop renderer unmounts stopped/errored active hosts, updates Settings dialog live and passes workspaceId to openInFolder (UI-8, UI-15)",
  { timeout: 60_000 },
  async (t) => {
    const root = await createTestDirectory(t, "maybecode-desktop/renderer-regressions");
    const wsManaged = join(root, "managed-proj");
    const wsAttached = join(root, "attached-proj");
    await mkdir(wsManaged, { recursive: true });
    await mkdir(wsAttached, { recursive: true });

    const managedHost = await startStubHost("managed-proj", wsManaged);
    const attachedHost = await startStubHost("attached-proj", wsAttached);
    t.after(async () => {
      await Promise.allSettled([managedHost.server.close(), attachedHost.server.close()]);
    });

    const targets = new Map([
      [
        "ws-managed",
        {
          workspaceId: "ws-managed",
          url: managedHost.server.url,
          token: managedHost.token,
          hostId: managedHost.host.hostId,
        },
      ],
      [
        "ws-attached",
        {
          workspaceId: "ws-attached",
          url: attachedHost.server.url,
          token: attachedHost.token,
          hostId: attachedHost.host.hostId,
        },
      ],
    ]);
    const assetServer = await startDesktopAssetServer({
      resolveTarget: (id) => targets.get(id),
    });
    const browser = await chromium.launch({ headless: true });
    t.after(async () => {
      await browser.close();
      await assetServer.close();
    });

    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const workspaces = [
      { id: "ws-managed", name: "managed-proj", path: wsManaged, kind: "managed", createdAt: 1, lastOpenedAt: 20 },
      { id: "ws-attached", name: "attached-proj", path: wsAttached, kind: "attached", createdAt: 2, lastOpenedAt: 10 },
    ];

    await page.addInitScript(
      ({ sessionToken, initialWorkspaces }) => {
        const runtimeListeners = new Set();
        let runtimes = [
          { workspaceId: "ws-managed", status: "running", proxyPath: "/hosts/ws-managed" },
          { workspaceId: "ws-attached", status: "running", proxyPath: "/hosts/ws-attached" },
        ];
        window.__openInFolderCalls = [];
        window.__emitRuntime = (next) => {
          runtimes = next;
          for (const listener of runtimeListeners) listener(next);
        };
        window.maybecodeDesktop = {
          platform: "win32",
          bootstrap: async () => ({ sessionToken, platform: "win32", uiState: {} }),
          listWorkspaces: async () => initialWorkspaces,
          listRuntimeStates: async () => runtimes,
          pickDirectory: async () => null,
          addWorkspace: async () => initialWorkspaces[0],
          removeWorkspace: async () => true,
          togglePinWorkspace: async () => null,
          openWorkspace: async (id) =>
            runtimes.find((r) => r.workspaceId === id) ?? { workspaceId: id, status: "stopped" },
          setActiveWorkspace: async () => {},
          stopHost: async (id) => {
            window.__emitRuntime(runtimes.filter((r) => r.workspaceId !== id));
          },
          restartHost: async (id) => {
            const next = { workspaceId: id, status: "running", proxyPath: `/hosts/${id}` };
            window.__emitRuntime([...runtimes.filter((r) => r.workspaceId !== id), next]);
            return next;
          },
          readHostLogs: async () => ["[ready] ok"],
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
          openInFolder: async (workspaceId) => {
            window.__openInFolderCalls.push(workspaceId);
          },
          resolveDroppedPaths: async () => [],
          notify: async () => {},
          windowAction: async () => {},
          onRuntimeChange: (listener) => {
            runtimeListeners.add(listener);
            return () => runtimeListeners.delete(listener);
          },
          onFocusWorkspace: () => () => {},
          getPathForFile: () => "",
        };
      },
      { sessionToken: assetServer.sessionToken, initialWorkspaces: workspaces },
    );

    await page.goto(assetServer.url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('.ws-switcher-trigger[data-workspace-id="ws-managed"]');
    await page.waitForSelector(".workbench .composer textarea");

    // 1. UI-8: Open Settings dialog and stop the active managed host -> dialog row updates live AND main workbench unmounts to error overlay
    await page.keyboard.press("Control+,");
    await page.waitForSelector(".desktop-settings-dialog[open]");
    await page.click('.desktop-settings-dialog button[data-settings-tab="hosts"]');
    await page.locator(".host-manager-row", { hasText: "managed-proj" }).getByRole("button", { name: "停止" }).click();
    await until(t, async () => {
      const meta = await page.locator(".host-manager-row", { hasText: "managed-proj" }).textContent();
      return (meta ?? "").includes("stopped") && (meta ?? "").includes("启动");
    });
    await page.locator(".desktop-settings-dialog button", { hasText: "关闭" }).click();

    await page.waitForSelector(".desktop-host-state");
    assert.equal(await page.locator(".workbench").count(), 0, "Stopped active host must unmount workbench");
    assert.match((await page.locator(".desktop-host-state").textContent()) ?? "", /本地工作区宿主已停止/u);

    // 2. UI-15: Clicking "在文件夹中打开" sends workspaceId ("ws-managed"), not raw filesystem path
    await page.locator(".desktop-host-state button", { hasText: "在文件夹中打开" }).click();
    await until(t, async () => (await page.evaluate(() => window.__openInFolderCalls.length)) === 1);
    assert.deepEqual(await page.evaluate(() => window.__openInFolderCalls), ["ws-managed"]);

    // 3. UI-8: Switch to attached host from the unified fallback sidebar switcher, then simulate disconnect error -> shows attached-specific recovery actions (no "重试启动")
    await page.click(".ws-switcher-trigger");
    await page.waitForSelector('.ws-switcher-popover .ws-item[data-workspace-id="ws-attached"]');
    await page.click('.ws-switcher-popover .ws-item[data-workspace-id="ws-attached"]');
    await page.waitForSelector(".workbench .composer textarea");
    await page.evaluate(() => {
      window.__emitRuntime([{ workspaceId: "ws-attached", status: "error", error: "外部宿主已断开连接。" }]);
    });
    await page.waitForSelector(".desktop-host-state");
    assert.equal(await page.locator('.desktop-host-state button:has-text("重新附着")').count(), 1);
    assert.equal(await page.locator('.desktop-host-state button:has-text("断开附着")').count(), 1);
    assert.equal(await page.locator('.desktop-host-state button:has-text("重试启动")').count(), 0);
    assert.deepEqual(pageErrors, []);
  },
);

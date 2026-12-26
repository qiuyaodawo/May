import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createTestDirectory, until } from "@sortedyuan/test-support";
import { AgentWorkspace, defineAgent } from "@sortedyuan/may";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { InMemorySessionCatalog } from "@sortedyuan/may/session";
import { ApplicationUiHost } from "@sortedyuan/ui-client/application";
import { startUiServer } from "@sortedyuan/ui-client/server";
import { startDesktopAssetServer } from "../../dist/main/asset-server.js";

const VISUAL_DIR = resolve(process.cwd(), "../../.test-output/desktop-visual");

async function createDemoHost(title, workspacePath) {
  const store = new InMemorySessionStore();
  let calls = 0;
  const slashCommands = [];
  const definition = defineAgent({
    model: {
      async *stream(request) {
        calls += 1;
        const lastUser = [...request.messages].reverse().find((msg) => msg.role === "user");
        const prompt = lastUser ? lastUser.content.map((p) => p.text ?? "").join("") : "";
        if (calls === 1) {
          yield {
            type: "response.completed",
            message: {
              role: "assistant",
              content: [],
              toolCalls: [{ id: "read-1", name: "read_file", input: { path: "src/index.ts" } }],
            },
          };
          return;
        }
        yield {
          type: "response.completed",
          message: {
            role: "assistant",
            content: [
              {
                type: "text",
                text: `已检查 \`src/index.ts\`（${title}），工作区状态正常：\n\n\`\`\`ts\nexport const ready = true;\n// 请求：${prompt.slice(0, 100)}\n\`\`\``,
              },
            ],
          },
        };
      },
    },
    tools: [
      {
        name: "read_file",
        description: "Read file",
        inputSchema: { type: "object", properties: { path: { type: "string" } } },
        execute: () => "export const ready = true;\n",
      },
    ],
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
    product: {
      id: "maybecode",
      title,
      subtitle: "本地优先代码工作台",
      resourceKind: "session",
      suggestions: ["检查工作区状态", "分析关键模块"],
    },
    commands: ["console.execute"],
    controls: () => ({ inputCommand: "console.execute", cancelCommand: "run.cancel", busy: false }),
    complete: () => [{ text: "/help", description: "显示帮助" }],
    execute: async (cmd) => {
      if (cmd.name === "console.execute") {
        slashCommands.push(cmd.args.text ?? "");
        return { output: { title: "帮助", text: `Slash OK: ${cmd.args.text ?? ""}` } };
      }
      return {};
    },
    contextUsage: () => ({ usedTokens: 31_200, maxTokens: 128_000, percent: 24.4 }),
  });
  const token = `demo-host-token-${title.replace(/\W+/gu, "")}-0123456789abcdef`;
  const server = await startUiServer({ host, token, port: 0, assets: new Map(), close: () => host.close() });
  return { app, host, server, token, slashCommands };
}

test(
  "Desktop shell renders unified single-sidebar workspace switcher, multi-workspace switching, dialogs, drop-file @path + slash commands, stale-drop guard and monochrome themes",
  { timeout: 90_000 },
  async (t) => {
    await mkdir(VISUAL_DIR, { recursive: true });
    const root = await createTestDirectory(t, "maybecode-desktop/browser");
    const wsAlpha = join(root, "alpha-app");
    const wsBeta = join(root, "beta-service");
    const sampleFile = join(wsAlpha, "README.md");
    await mkdir(wsAlpha, { recursive: true });
    await mkdir(wsBeta, { recursive: true });
    await writeFile(sampleFile, "# Alpha\n", "utf8");

    const hostAlpha = await createDemoHost("alpha-app", wsAlpha);
    const hostBeta = await createDemoHost("beta-service", wsBeta);
    t.after(async () => {
      await Promise.allSettled([hostAlpha.server.close(), hostBeta.server.close()]);
    });

    await (
      await hostAlpha.app.submit({ input: "检查项目入口并汇报状态" })
    ).result;

    const targets = new Map([
      [
        "ws-alpha",
        { workspaceId: "ws-alpha", url: hostAlpha.server.url, token: hostAlpha.token, hostId: hostAlpha.host.hostId },
      ],
      [
        "ws-beta",
        { workspaceId: "ws-beta", url: hostBeta.server.url, token: hostBeta.token, hostId: hostBeta.host.hostId },
      ],
    ]);
    const assetServer = await startDesktopAssetServer({
      resolveTarget: (id) => targets.get(id),
    });
    t.after(() => assetServer.close());

    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 1360, height: 840 } });
    const page = await context.newPage();

    const consoleErrors = [];
    const pageErrors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const workspaces = [
      {
        id: "ws-alpha",
        name: "alpha-app",
        path: wsAlpha,
        kind: "managed",
        pinned: true,
        createdAt: 1,
        lastOpenedAt: 20,
      },
      { id: "ws-beta", name: "beta-service", path: wsBeta, kind: "managed", createdAt: 2, lastOpenedAt: 10 },
    ];

    await page.addInitScript(
      ({ sessionToken, initialWorkspaces, samplePath }) => {
        let currentWorkspaces = [...initialWorkspaces];
        let prefs = { maxActiveHosts: 4, closeToTray: false };
        const uiState = {};
        let pendingDropResolver = null;
        window.__holdNextDrop = false;
        window.__flushHeldDrop = () => {
          if (pendingDropResolver) {
            const fn = pendingDropResolver;
            pendingDropResolver = null;
            fn();
          }
        };
        const runtimes = [
          { workspaceId: "ws-alpha", status: "running", proxyPath: "/hosts/ws-alpha" },
          { workspaceId: "ws-beta", status: "running", proxyPath: "/hosts/ws-beta" },
        ];
        window.maybecodeDesktop = {
          platform: "win32",
          bootstrap: async () => ({ sessionToken, platform: "win32", uiState: { ...uiState } }),
          listWorkspaces: async () => currentWorkspaces,
          listRuntimeStates: async () => runtimes,
          pickDirectory: async () => null,
          addWorkspace: async () => currentWorkspaces[0],
          removeWorkspace: async (id) => {
            currentWorkspaces = currentWorkspaces.filter((item) => item.id !== id);
            return true;
          },
          togglePinWorkspace: async (id) => {
            currentWorkspaces = currentWorkspaces.map((item) =>
              item.id === id ? { ...item, pinned: !item.pinned } : item,
            );
            return currentWorkspaces.find((item) => item.id === id) ?? null;
          },
          openWorkspace: async (id) =>
            runtimes.find((r) => r.workspaceId === id) ?? { workspaceId: id, status: "stopped" },
          setActiveWorkspace: async () => {},
          stopHost: async () => {},
          restartHost: async (id) =>
            runtimes.find((r) => r.workspaceId === id) ?? {
              workspaceId: id,
              status: "running",
              proxyPath: `/hosts/${id}`,
            },
          readHostLogs: async (id) => [`[ready] host for ${id} listening on 127.0.0.1`, "[out] workspace initialized"],
          attachLoginUrl: async () => {
            throw new Error("未在链接中找到一次性连接凭据");
          },
          attachWithToken: async () => {
            throw new Error("控制令牌无效");
          },
          detachWorkspace: async () => {},
          getPreferences: async () => ({ ...prefs }),
          setPreferences: async (patch) => {
            prefs = { ...prefs, ...patch };
            return { ...prefs };
          },
          pickMaybeCodeBinary: async () => ({ ...prefs }),
          clearMaybeCodeBinary: async () => ({ ...prefs }),
          setUiState: async (key, value) => {
            uiState[key] = value;
          },
          openInFolder: async () => {},
          resolveDroppedPaths: (paths) => {
            const entries = paths.map((p) => ({
              path: p || samplePath,
              name: (p || samplePath).split(/[/\\]/u).at(-1) || "README.md",
              isDirectory: false,
            }));
            if (window.__holdNextDrop) {
              window.__holdNextDrop = false;
              return new Promise((resolveDrop) => {
                pendingDropResolver = () => resolveDrop(entries);
              });
            }
            return Promise.resolve(entries);
          },
          notify: async () => {},
          windowAction: async () => {},
          onRuntimeChange: () => () => {},
          onFocusWorkspace: () => () => {},
          getPathForFile: (file) =>
            file && file.name ? `${samplePath.replace(/README\.md$/u, "")}${file.name}` : samplePath,
        };
      },
      { sessionToken: assetServer.sessionToken, initialWorkspaces: workspaces, samplePath: sampleFile },
    );

    await page.goto(assetServer.url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('.ws-switcher-trigger[data-workspace-id="ws-alpha"]');
    await page.waitForSelector(".workbench .message-tool");

    // Toggle dark Graphite theme via Ctrl+Shift+D shortcut and verify settled styles
    await page.keyboard.press("Control+Shift+D");
    await until(t, async () => {
      const info = await page.evaluate(() => ({
        mode: document.documentElement.dataset.mode,
        theme: document.documentElement.dataset.theme,
        transitioning: document.documentElement.classList.contains("theme-transitioning"),
        bodyBg: getComputedStyle(document.body).backgroundColor,
        sidebarBg: getComputedStyle(document.querySelector(".sidebar")).backgroundColor,
      }));
      return (
        info.mode === "dark" &&
        info.theme === "monochrome" &&
        !info.transitioning &&
        info.bodyBg === "rgb(27, 27, 30)" &&
        info.sidebarBg === "rgb(22, 22, 24)"
      );
    });
    await page.screenshot({ path: join(VISUAL_DIR, "01-desktop-dark.png") });

    // Light mode screenshot
    await page.keyboard.press("Control+Shift+D");
    await until(t, async () => {
      const info = await page.evaluate(() => ({
        mode: document.documentElement.dataset.mode,
        transitioning: document.documentElement.classList.contains("theme-transitioning"),
        bodyBg: getComputedStyle(document.body).backgroundColor,
        sidebarBg: getComputedStyle(document.querySelector(".sidebar")).backgroundColor,
      }));
      return (
        info.mode === "light" &&
        !info.transitioning &&
        info.bodyBg === "rgb(255, 255, 255)" &&
        info.sidebarBg === "rgb(246, 246, 247)"
      );
    });
    await page.screenshot({ path: join(VISUAL_DIR, "02-desktop-light.png") });

    // Switch back to dark mode
    await page.keyboard.press("Control+Shift+D");
    await page.keyboard.press("Control+Shift+D");
    await until(t, async () => {
      const info = await page.evaluate(() => ({
        mode: document.documentElement.dataset.mode,
        transitioning: document.documentElement.classList.contains("theme-transitioning"),
        bodyBg: getComputedStyle(document.body).backgroundColor,
      }));
      return info.mode === "dark" && !info.transitioning && info.bodyBg === "rgb(27, 27, 30)";
    });

    // Stale async drop guard: start a drop in alpha-app, switch to beta-service BEFORE it resolves, then flush it
    await page.evaluate(() => {
      window.__holdNextDrop = true;
      const dt = new DataTransfer();
      dt.items.add(new File(["stale"], "STALE_FROM_ALPHA.ts", { type: "text/plain" }));
      window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await page.click(".ws-switcher-trigger");
    await page.waitForSelector('.ws-switcher-popover .ws-item[data-workspace-id="ws-beta"]');
    await page.click('.ws-switcher-popover .ws-item[data-workspace-id="ws-beta"]');
    await page.waitForSelector('.ws-switcher-trigger[data-workspace-id="ws-beta"]');
    await until(t, async () => (await page.locator(".ws-switcher-name").textContent()) === "beta-service");
    await page.evaluate(() => window.__flushHeldDrop());
    assert.equal(
      await page.locator(".drop-chip").count(),
      0,
      "Stale drop from workspace A must not appear in workspace B",
    );

    // Drop a file in beta-service:
    //  (a) Send button becomes enabled even with empty textarea
    //  (b) Running `/help` executes as a slash command AND keeps the chip intact
    //  (c) Submitting empty textarea with the chip sends `@...README.md` cleanly
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["hello"], "README.md", { type: "text/markdown" }));
      window.dispatchEvent(new DragEvent("dragenter", { dataTransfer: dt, bubbles: true, cancelable: true }));
      window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await page.waitForSelector(".drop-chip");
    await page.waitForSelector(".workbench .connection-dot.connected", { state: "attached" });
    assert.equal(
      await page.locator('.send-button[type="submit"]').isDisabled(),
      false,
      "Send button must be enabled when files are attached even if textarea is empty",
    );

    await page.fill(".composer textarea", "/help");
    await page.click('.send-button[type="submit"]');
    await until(t, () => hostBeta.slashCommands.includes("/help"));
    await until(t, async () => (await page.locator(".composer textarea").inputValue()) === "");
    assert.equal(await page.locator(".drop-chip").count(), 1, "Slash command must not consume attached file chips");

    // Now submit with empty textarea — chip-only submission — while holding the POST in flight and dropping a 2nd file!
    // The newly dropped 2nd file MUST be preserved after the 1st submission commits.
    let releaseCommandRoute;
    const commandPaused = new Promise((resolvePaused) => {
      page.route(
        "**/hosts/ws-beta/api/ui/commands",
        async (route) => {
          resolvePaused();
          await new Promise((resolveHold) => {
            releaseCommandRoute = resolveHold;
          });
          await route.continue();
        },
        { times: 1 },
      );
    });

    await page.click('.send-button[type="submit"]');
    await commandPaused;

    // While the first submission (README.md) is in flight:
    // remove the old README.md chip, re-drop the SAME README.md path, and also drop NOTES.md.
    // Both newly added chips MUST survive when the first submission commits!
    await page.click('.drop-chip-remove[aria-label="移除引用 README.md"]');
    await until(t, async () => (await page.locator(".drop-chip").count()) === 0);
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["re-added"], "README.md", { type: "text/markdown" }));
      dt.items.add(new File(["notes"], "NOTES.md", { type: "text/markdown" }));
      window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await until(t, async () => (await page.locator(".drop-chip").count()) === 2);

    releaseCommandRoute();
    await until(t, async () => ((await page.locator(".messages").textContent()) ?? "").includes("README.md"));
    const remainingChips = await page.locator(".drop-chip-name").allTextContents();
    assert.deepEqual(
      remainingChips,
      ["README.md", "NOTES.md"],
      "Committing an in-flight submission must remove only its captured attachment instances, preserving re-dropped same-path and new files",
    );

    // Open Settings & Host Logs dialog via Ctrl+,
    await page.keyboard.press("Control+,");
    await page.waitForSelector(".desktop-settings-dialog[open]");
    await page.screenshot({ path: join(VISUAL_DIR, "03-desktop-settings.png") });
    await page.click('.desktop-settings-dialog button[data-settings-tab="hosts"]');
    await until(t, async () => ((await page.locator(".host-logs").textContent()) ?? "").includes("[ready]"));
    await page.screenshot({ path: join(VISUAL_DIR, "09-desktop-settings-hosts.png") });
    await page.click('.desktop-settings-dialog button:has-text("关闭")');

    // Open Attach /web dialog via rail button
    await page.click('button[aria-label="附着终端 /web 会话"]');
    await page.waitForSelector(".desktop-dialog[open]");
    await page.screenshot({ path: join(VISUAL_DIR, "04-desktop-attach.png") });
    await page.click('.desktop-dialog button:has-text("取消")');

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    assert.equal(overflow, 0, "Desktop shell must have zero horizontal overflow");
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join("; ")}`);
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  },
);

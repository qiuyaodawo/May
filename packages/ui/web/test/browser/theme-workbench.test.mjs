import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { testOutputRoot } from "@sortedyuan/test-support";
import { AgentWorkspace, defineAgent } from "@sortedyuan/may";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { InMemorySessionCatalog } from "@sortedyuan/may/session/catalog";
import { ApplicationUiHost } from "@sortedyuan/ui-client/application";
import { startUiServer } from "@sortedyuan/ui-client/server";
import { chromium } from "playwright";
import { webUiAssets } from "../../dist/assets.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../..");

test(
  "Monochrome 工程工作台支持浅/深色切换、自定义无框下拉、工具耗时、上下文环及宽屏带行号 Diff",
  { timeout: 120_000 },
  async (t) => {
    const outDir = join(testOutputRoot, "web-ui-visual");
    await mkdir(outDir, { recursive: true });

    const store = new InMemorySessionStore();
    const catalog = new InMemorySessionCatalog();
    const definition = defineAgent({
      model: {
        async *stream() {
          yield {
            type: "response.completed",
            message: { role: "assistant", content: [{ type: "text", text: "Done" }] },
          };
        },
      },
      permissionPolicy: () => "ask",
      sessionHistory: false,
      requestRecording: "off",
    });

    const app = await AgentWorkspace.open({
      workspace: repoRoot,
      store,
      catalog,
      openApplication: (selection) => definition.open({ ...selection, store }),
    });
    let server, browser;
    t.after(async () => {
      await browser?.close();
      await server?.close();
      await app.close();
    });

    await app.renameSession(app.sessionId, "空会话迎宾预览");
    await app.newSession();
    await app.renameSession(app.sessionId, "重构 Web UI 主题与 Diff 视图");
    const richSessionId = app.sessionId;

    const append = async (payload) => {
      const existing = await store.read(richSessionId);
      await store.append({ sessionId: richSessionId, seq: existing.length + 1, ...payload });
    };

    const t0 = Date.now() - 12_000;
    const samplePatch =
      [
        "--- a/packages/ui/web/src/theme.ts",
        "+++ b/packages/ui/web/src/theme.ts",
        "@@ -10,4 +10,5 @@ export function createThemeController() {",
        "   const root = document.documentElement;",
        "-  let mode = 'system';",
        "+  let prefs = readPreferences();",
        "+  root.dataset.theme = prefs.palette;",
        "   return { controls, dispose };",
        " }",
      ].join("\n") + "\n";

    await append({
      timestamp: t0,
      type: "input.submitted",
      message: {
        role: "user",
        content: [{ type: "text", text: "请帮我重构 Web UI 为黑白灰工程工作台，并检查 Diff 渲染。" }],
      },
    });
    await append({ timestamp: t0 + 50, type: "run.started", runId: "run-demo-1" });
    await append({
      timestamp: t0 + 100,
      type: "tool.started",
      runId: "run-demo-1",
      step: 1,
      call: { id: "call-read-1", name: "read_file", input: { path: "packages/ui/web/assets/workbench-tokens.css" } },
    });
    await append({
      timestamp: t0 + 280,
      type: "tool.completed",
      runId: "run-demo-1",
      step: 1,
      call: { id: "call-read-1", name: "read_file", input: { path: "packages/ui/web/assets/workbench-tokens.css" } },
      output: "Read 142 lines from packages/ui/web/assets/workbench-tokens.css",
    });
    await append({
      timestamp: t0 + 350,
      type: "tool.started",
      runId: "run-demo-1",
      step: 1,
      call: { id: "call-edit-2", name: "edit_file", input: { path: "packages/ui/web/src/theme.ts" } },
    });
    await append({
      timestamp: t0 + 1_920,
      type: "tool.presentation",
      runId: "run-demo-1",
      step: 1,
      toolCallId: "call-edit-2",
      kind: "maybecode.change-preview",
      version: 1,
      data: { path: "packages/ui/web/src/theme.ts", additions: 2, deletions: 1, diff: samplePatch },
    });
    await append({
      timestamp: t0 + 1_960,
      type: "tool.completed",
      runId: "run-demo-1",
      step: 1,
      call: { id: "call-edit-2", name: "edit_file", input: { path: "packages/ui/web/src/theme.ts" } },
      output: "Updated packages/ui/web/src/theme.ts (+2 -1)",
    });
    await append({
      timestamp: t0 + 2_200,
      type: "assistant.completed",
      runId: "run-demo-1",
      step: 2,
      message: {
        role: "assistant",
        content: [
          { type: "reasoning", text: "核对 tokens 与布局结构，确保兼容所有浏览器回归测试。" },
          {
            type: "text",
            text: '已完成核心主题令牌与左对齐工程信息流升级：\n\n1. 收敛为统一黑白灰工作台，保留 `跟随系统 / 深色 / 浅色` 显式切换。\n2. 顶部栏收敛为 `44px`，右侧检查器与侧栏支持拖拽调宽。\n3. 工作区 Diff 视图保持双栏带行号布局。\n\n```ts\nconst theme = createThemeController();\ntheme.setPreferences({ mode: "dark" });\n```',
          },
        ],
      },
    });
    await append({
      timestamp: t0 + 2_250,
      type: "run.completed",
      runId: "run-demo-1",
      result: { status: "completed" },
    });

    const host = new ApplicationUiHost(app, {
      product: {
        id: "maybecode",
        title: "MaybeCode",
        resourceKind: "session",
        subtitle: "",
        suggestions: [],
      },
      workspace: async () => ({
        path: repoRoot,
        status: "ready",
        autoCommit: true,
        branch: "main",
        commit: "9f4e2a1b3c4d",
      }),
      forkPoints: async () => [
        {
          id: "fp-1",
          sessionId: richSessionId,
          runId: "run-demo-1",
          createdAt: t0,
          userPreview: "请帮我重构 Web UI 为黑白灰工程工作台",
          assistantPreview: "已完成核心主题令牌与左对齐工程信息流升级",
          available: true,
          branch: "main",
          commit: "9f4e2a1b3c4d",
          worktreeAvailable: true,
        },
      ],
      contextUsage: async () => ({ usedTokens: 18420, maxTokens: 64000, percent: 29 }),
      choices: async () => [
        {
          command: "model.switch",
          label: "模型配置",
          value: "deepseek-chat",
          options: [
            { value: "deepseek-chat", label: "deepseek-chat" },
            { value: "claude-sonnet-4-5", label: "claude-sonnet-4-5" },
          ],
        },
        {
          command: "effort.set",
          label: "Reasoning effort",
          value: "high",
          options: [{ value: "high", label: "high" }],
        },
        {
          command: "permission.set",
          label: "Permissions",
          value: "default",
          options: [{ value: "default", label: "Default" }],
        },
      ],
      commands: ["model.switch", "effort.set", "permission.set", "session.fork", "changes.view"],
      panels: async () => [
        {
          id: "model",
          title: "模型",
          fields: [
            { label: "当前模型", value: "deepseek-chat" },
            { label: "Provider", value: "deepseek" },
          ],
        },
        { id: "permissions", title: "权限模式", fields: [{ label: "Mode", value: "Default" }] },
      ],
      execute: async (command) => {
        if (command.name === "changes.view") {
          return {
            diff: {
              scope: "session",
              title: "本次会话文件变化",
              from: "9f4e2a1b3c4d",
              uncommitted: true,
              files: [
                {
                  path: "packages/ui/web/src/theme.ts",
                  status: "modified",
                  binary: false,
                  additions: 2,
                  deletions: 1,
                  patch: samplePatch,
                },
                {
                  path: "packages/ui/web/assets/workbench-tokens.css",
                  status: "added",
                  binary: false,
                  additions: 4,
                  deletions: 0,
                  patch: "@@ -0,0 +1,4 @@\n+:root {\n+  --bg: #1b1b1e;\n+  --ink: #eeeef0;\n+}",
                },
              ],
            },
          };
        }
        return {};
      },
    });

    const extensionModule =
      'import { changePreviewRenderer } from "/webui/index.js";\nexport const extensions = { presentations: { "maybecode.change-preview": { 1: changePreviewRenderer } } };\n';
    const assets = new Map(
      await webUiAssets("MaybeCode", "session", {
        extensionModule,
        browserLogin: true,
      }),
    );

    server = await startUiServer({
      host,
      assets,
      token: randomBytes(32).toString("hex"),
      browserLogin: true,
      port: 0,
      close: () => host.close(),
    });

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(server.createLoginUrl());
    await page.locator(".workbench").waitFor({ state: "visible" });
    await page.locator(".tool-card").first().waitFor({ state: "visible" });

    // 验证工具耗时徽标仅对 >=1000ms 的调用在头部显示
    const durations = await page.locator(".tool-duration").allTextContents();
    assert.deepEqual(durations, ["1.6s"]);

    // 验证上下文用量环显示 29%
    await page.locator(".context-ring:not([hidden])").waitFor({ state: "visible" });
    assert.equal(await page.locator(".context-ring-label").textContent(), "29%");

    // 验证输入区使用无框自定义下拉（无原生 select）且仅保留单一明暗切换按钮
    assert.equal(await page.locator(".composer select").count(), 0);
    assert.equal(await page.locator(".theme-toggle-button").count(), 1);
    const modelCombo = page.getByRole("combobox", { name: "模型配置", exact: true });
    await modelCombo.click();
    await page.getByRole("listbox", { name: "模型配置", exact: true }).waitFor({ state: "visible" });
    await page.keyboard.press("Escape");

    const waitThemeSettled = () =>
      page.waitForFunction(() => !document.documentElement.classList.contains("theme-transitioning"));

    // 切换为深色 Graphite 并展开第 2 个工具与右侧详情面板
    const modeToggle = page.locator(".theme-toggle-button").first();
    await modeToggle.click(); // system -> dark
    await waitThemeSettled();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.mode), "dark");
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "monochrome");
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(27, 27, 30)");
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.querySelector(".sidebar")).backgroundColor),
      "rgb(22, 22, 24)",
    );

    await page.locator(".tool-card summary").nth(1).click();
    await page.locator(".icon-button[aria-label='显示或隐藏详情']").click();
    await page.locator(".details-panel").waitFor({ state: "visible" });
    await page.screenshot({ path: join(outDir, "01-dark-monochrome-desktop.png") });

    // 切换为浅色 Architectural Paper 模式
    await modeToggle.click(); // dark -> light
    await waitThemeSettled();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.mode), "light");
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(255, 255, 255)");
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.querySelector(".sidebar")).backgroundColor),
      "rgb(246, 246, 247)",
    );
    await page.screenshot({ path: join(outDir, "02-light-monochrome-desktop.png") });

    // 切回深色模式并打开双栏带行号 Diff 视图
    await modeToggle.click(); // light -> system
    await modeToggle.click(); // system -> dark
    await waitThemeSettled();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.mode), "dark");
    await page.getByRole("button", { name: "查看文件变化", exact: true }).click();
    await page.locator(".workspace-patch .diff-gutter").first().waitFor({ state: "visible" });
    // samplePatch ends with trailing "\n": 2 file headers + 1 hunk header + 6 body rows = 9 rows (no phantom 10th row)
    assert.equal(await page.locator(".workspace-patch .diff-row").count(), 9);
    const lastRowText = await page.locator(".workspace-patch .diff-row").last().locator(".diff-code").textContent();
    assert.equal(lastRowText, " }");
    await page.screenshot({ path: join(outDir, "03-dark-monochrome-diff.png") });
    await page.locator(".workspace-dialog").getByRole("button", { name: "关闭", exact: true }).click();

    // 关闭详情并查看空会话迎宾页
    await page.locator(".icon-button[aria-label='显示或隐藏详情']").click();
    await page.locator('.resource-item[title="空会话迎宾预览"]').click();
    await page.locator(".welcome").waitFor({ state: "visible" });
    await page.screenshot({ path: join(outDir, "04-empty-dark-monochrome.png") });

    // 窄屏 390x844 无横向溢出检查
    await page.locator('.resource-item[title="重构 Web UI 主题与 Diff 视图"]').click();
    await page.locator(".tool-card").first().waitFor({ state: "visible" });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await page.screenshot({ path: join(outDir, "05-mobile-dark-monochrome.png") });

    assert.deepEqual(errors, []);
  },
);

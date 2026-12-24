import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import { createTestDirectory, until } from "@sortedyuan/test-support";

const ENTRY_POINT = fileURLToPath(new URL("../../dist/main/index.js", import.meta.url));
const FIXTURE_HOST_BIN = fileURLToPath(new URL("../fixtures/fixture-host.mjs", import.meta.url));
const REAL_MAYBECODE_BIN = fileURLToPath(new URL("../../../maybecode/dist/bin.js", import.meta.url));
const VISUAL_DIR = resolve(process.cwd(), "../../.test-output/desktop-visual");

function parseNodeVersion(raw) {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(raw.trim());
  assert.ok(match, `Unexpected Node version: ${raw}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function versionAtLeast(actual, required) {
  for (let i = 0; i < 3; i += 1) {
    if (actual[i] !== required[i]) return actual[i] > required[i];
  }
  return true;
}

async function writeStubMayConfig(configPath) {
  await writeFile(
    configPath,
    JSON.stringify(
      {
        defaultModel: "local-stub",
        providers: {
          stub: {
            adapter: "openai-responses",
            baseURL: "http://127.0.0.1:9/v1",
            apiKey: "stub-key-not-used",
          },
        },
        models: {
          "local-stub": {
            provider: "stub",
            model: "gpt-4.1",
          },
        },
      },
      null,
      2,
    ),
    "utf8",
  );
}

test(
  "Real Electron embeds Node >= 22.16.0 and launches real MaybeCode CLI --ready-json cleanly with stdin EOF shutdown",
  { timeout: 60_000 },
  async (t) => {
    const root = await createTestDirectory(t, "maybecode-desktop/real-cli-electron-node");
    const workspaceDir = join(root, "real-ws");
    const configPath = join(root, "may-config.json");
    await mkdir(workspaceDir, { recursive: true });
    await writeStubMayConfig(configPath);

    const require = createRequire(import.meta.url);
    const electronBin = String(require("electron"));
    const nodeVersionOutput = await new Promise((resolveOut, rejectOut) => {
      const child = spawn(electronBin, ["-p", "process.versions.node"], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        out += chunk;
      });
      child.once("error", rejectOut);
      child.once("exit", (code) => {
        if (code === 0) resolveOut(out.trim());
        else rejectOut(new Error(`Electron node version probe failed with exit code ${code}`));
      });
    });
    assert.ok(
      versionAtLeast(parseNodeVersion(nodeVersionOutput), [22, 16, 0]),
      `Embedded Electron Node ${nodeVersionOutput} must satisfy MaybeCode engines.node >= 22.16.0`,
    );

    const token = "electron-real-cli-token-0123456789abc";
    const cliChild = spawn(
      electronBin,
      [REAL_MAYBECODE_BIN, "--config", configPath, "--ui", "web", "--port", "0", "--ready-json", workspaceDir],
      {
        cwd: workspaceDir,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          MAYBECODE_CONTROL_TOKEN: token,
          MAY_DATA_DIR: join(root, "may-data"),
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    t.after(() => {
      if (cliChild.exitCode === null && cliChild.signalCode === null) cliChild.kill("SIGKILL");
    });

    let stderr = "";
    cliChild.stderr.setEncoding("utf8");
    cliChild.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    let stdoutAll = "";
    const ready = await new Promise((resolveReady, rejectReady) => {
      let buf = "";
      cliChild.stdout.setEncoding("utf8");
      cliChild.stdout.on("data", (chunk) => {
        stdoutAll += chunk;
        buf += chunk;
        let idx = buf.indexOf("\n");
        while (idx >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line.startsWith("{")) {
            try {
              const parsed = JSON.parse(line);
              if (parsed.type === "maybecode.web.ready") {
                resolveReady(parsed);
                return;
              }
            } catch {
              // Ignore non-JSON output lines.
            }
          }
          idx = buf.indexOf("\n");
        }
      });
      cliChild.once("exit", (code) =>
        rejectReady(new Error(`Real CLI exited before ready (code=${code}): stdout=${stdoutAll} stderr=${stderr}`)),
      );
    });

    assert.equal(ready.type, "maybecode.web.ready");
    assert.match(ready.url, /^http:\/\/127\.0\.0\.1:\d+$/u);

    const snapRes = await fetch(`${ready.url}/api/ui/snapshot`, {
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
    });
    assert.equal(snapRes.status, 200);
    const snap = await snapRes.json();
    assert.equal(snap.product.id, "maybecode");

    // Graceful stdin EOF shutdown on real MaybeCode CLI
    const exitCode = await new Promise((resolveExit) => {
      cliChild.once("exit", (code) => resolveExit(code));
      cliChild.stdin.end();
    });
    assert.equal(exitCode, 0, stderr);
  },
);

test(
  "Real Electron app enforces sandbox/contextIsolation, loads preload IPC, persists theme/width across full restart and exits cleanly",
  { timeout: 90_000 },
  async (t) => {
    await mkdir(VISUAL_DIR, { recursive: true });
    const root = await createTestDirectory(t, "maybecode-desktop/electron-smoke");
    const dataDir = join(root, "desktop-data");
    const workspaceDir = join(root, "real-project");
    const configPath = join(root, "may-config.json");
    await mkdir(workspaceDir, { recursive: true });
    await writeStubMayConfig(configPath);

    const userDataDir = join(root, "electron-user-data");
    const launchEnv = {
      ...process.env,
      MAYBECODE_DESKTOP_DATA_DIR: dataDir,
      MAYBECODE_BIN: FIXTURE_HOST_BIN,
      MAY_CONFIG_PATH: configPath,
    };
    delete launchEnv.ELECTRON_RUN_AS_NODE;

    // --- Launch #1 ---
    const app1 = await electron.launch({ args: [`--user-data-dir=${userDataDir}`, ENTRY_POINT], env: launchEnv });
    t.after(async () => {
      await app1.close().catch(() => undefined);
    });

    const page1 = await app1.firstWindow();
    const errors1 = [];
    page1.on("console", (msg) => {
      if (msg.type() === "error") errors1.push(msg.text());
    });
    page1.on("pageerror", (error) => errors1.push(error.message));

    await page1.waitForSelector(".desktop-empty-title");
    assert.equal(await page1.locator(".desktop-empty-title").textContent(), "MaybeCode Desktop");
    await page1.screenshot({ path: join(VISUAL_DIR, "05-electron-empty-onboarding.png") });

    if (process.platform !== "darwin") {
      await page1.waitForSelector(".desktop-window-controls");
      const frameDelta = await app1.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (!win) return -1;
        return win.getBounds().height - win.getContentBounds().height;
      });
      assert.ok(frameDelta <= 2, `Expected frameless window without native title bar, got height delta=${frameDelta}`);

      const maxBtn = page1.locator(".desktop-win-maximize");
      assert.equal(await maxBtn.getAttribute("aria-label"), "最大化窗口");
      await maxBtn.click();
      await until(t, async () => (await maxBtn.getAttribute("aria-label")) === "还原窗口");
      assert.equal(
        await app1.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMaximized() ?? false),
        true,
      );
      await maxBtn.click();
      await until(t, async () => (await maxBtn.getAttribute("aria-label")) === "最大化窗口");
      assert.equal(
        await app1.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMaximized() ?? false),
        false,
      );
    }

    const securityCheck = await page1.evaluate(() => ({
      hasBridge: typeof window.maybecodeDesktop === "object" && window.maybecodeDesktop !== null,
      hasRequire: typeof globalThis.require !== "undefined",
      hasProcess: typeof globalThis.process !== "undefined",
      origin: window.location.origin,
    }));
    assert.equal(securityCheck.hasBridge, true);
    assert.equal(securityCheck.hasRequire, false, "nodeIntegration must remain disabled");
    assert.equal(securityCheck.hasProcess, false, "sandbox must isolate Node process from renderer");
    assert.match(securityCheck.origin, /^http:\/\/127\.0\.0\.1:\d+$/u);

    const added = await page1.evaluate((dir) => window.maybecodeDesktop.addWorkspace(dir), workspaceDir);
    assert.equal(added.name, "real-project");

    await page1.reload({ waitUntil: "domcontentloaded" });
    await page1.waitForSelector(`.ws-switcher-trigger[data-workspace-id="${added.id}"]`, { timeout: 20_000 });
    await page1.waitForSelector(".workbench .composer textarea", { timeout: 20_000 });

    // Switch theme to Dark AND resize sidebar via keyboard (248px + ArrowRight x2 = +32px -> 280px)
    await page1.locator(".theme-toggle-button").first().click(); // system -> dark
    const sidebarHandle = page1.locator('.resize-handle[aria-label="调整侧边栏宽度"]');
    await sidebarHandle.focus();
    await page1.keyboard.press("ArrowRight");
    await page1.keyboard.press("ArrowRight");

    // Submit message end-to-end through Electron -> AssetServer Reverse Proxy -> Spawned Host
    await page1.fill(".workbench .composer textarea", "hello from real electron");
    await page1.click('.workbench .send-button[type="submit"]');
    await until(t, async () =>
      ((await page1.locator(".workbench .messages").textContent()) ?? "").includes("Echo: hello from real electron"),
    );

    // Wait until uiState is flushed to workspaces.json
    await until(t, async () => {
      try {
        const parsed = JSON.parse(await readFile(join(dataDir, "workspaces.json"), "utf8"));
        const theme = parsed.uiState?.["may.ui.theme.v1"] ? JSON.parse(parsed.uiState["may.ui.theme.v1"]) : null;
        return theme?.mode === "dark" && parsed.uiState?.["may.ui.sidebarWidth.v1"] === "280";
      } catch {
        return false;
      }
    });

    const persisted = await readFile(join(dataDir, "workspaces.json"), "utf8");
    assert.ok(persisted.includes("real-project"));
    assert.ok(!persisted.includes("token"));
    assert.deepEqual(errors1, [], `Launch #1 errors: ${errors1.join("; ")}`);

    // Fully quit Electron #1
    await app1.close();

    // --- Launch #2 (brand-new process & brand-new random loopback port!) ---
    const app2 = await electron.launch({ args: [`--user-data-dir=${userDataDir}`, ENTRY_POINT], env: launchEnv });
    t.after(async () => {
      await app2.close().catch(() => undefined);
    });
    const page2 = await app2.firstWindow();
    const errors2 = [];
    page2.on("console", (msg) => {
      if (msg.type() === "error") errors2.push(msg.text());
    });
    page2.on("pageerror", (error) => errors2.push(error.message));

    await page2.waitForSelector(`.ws-switcher-trigger[data-workspace-id="${added.id}"]`, { timeout: 20_000 });
    await page2.waitForSelector(".workbench .composer textarea", { timeout: 20_000 });

    const restored = await page2.evaluate(() => ({
      origin: window.location.origin,
      mode: document.documentElement.dataset.mode,
      theme: document.documentElement.dataset.theme,
      sidebarWidth: document.querySelector(".workbench")?.style.getPropertyValue("--sidebar-w"),
    }));
    assert.notEqual(restored.origin, securityCheck.origin, "Second launch should have a fresh loopback port");
    assert.equal(restored.mode, "dark", "Theme mode must survive full Electron restart across port change");
    assert.equal(
      restored.theme,
      "monochrome",
      "Theme identifier must survive full Electron restart across port change",
    );
    assert.equal(restored.sidebarWidth, "280px", "Sidebar width must survive full Electron restart across port change");
    await page2.screenshot({ path: join(VISUAL_DIR, "07-electron-workbench-dark.png") });
    assert.deepEqual(errors2, [], `Launch #2 errors: ${errors2.join("; ")}`);

    await app2.close();
  },
);

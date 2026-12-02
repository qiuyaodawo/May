import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { createTestDirectory, until } from "@sortedyuan/test-support";
import { AgentWorkspace, defineAgent } from "@sortedyuan/may";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { InMemorySessionCatalog } from "@sortedyuan/may/session/catalog";
import { ApplicationUiHost } from "@sortedyuan/ui-client/application";
import { startUiServer } from "@sortedyuan/ui-client/server";
import { startDesktopAssetServer } from "../dist/main/asset-server.js";
import { formatWindowsCmdCommand, resolveHostSpawnSpec } from "../dist/main/host-process.js";
import { HostSupervisor } from "../dist/main/host-supervisor.js";
import { isBlockedUncOrDevicePath, resolveSafeDroppedPaths } from "../dist/main/path-guard.js";
import { RuntimeMonitor } from "../dist/main/runtime-monitor.js";
import { createTrayIconPng } from "../dist/main/tray-icon.js";
import { WorkspaceRegistry } from "../dist/main/workspace-registry.js";

test("WorkspaceRegistry ignores minimized/invalid windowBounds on save and falls back safely on load (UI-1)", async (t) => {
  const root = await createTestDirectory(t, "maybecode-desktop/window-bounds");
  const dataDir = join(root, "data");

  const registry = await WorkspaceRegistry.open(dataDir);
  await registry.saveWindowBounds({ x: 100, y: 120, width: 1280, height: 800 });
  // Simulate Windows minimized bounds (-32000, -32000, 160x28): must NOT overwrite valid geometry
  await registry.saveWindowBounds({ x: -32000, y: -32000, width: 160, height: 28 });
  assert.deepEqual(registry.getWindowBounds(), { x: 100, y: 120, width: 1280, height: 800 });

  // Pre-existing workspaces.json with minimized bounds must open cleanly with default bounds instead of failing closed
  const legacyDir = join(root, "legacy");
  await mkdir(legacyDir, { recursive: true });
  await writeFile(
    join(legacyDir, "workspaces.json"),
    JSON.stringify({
      version: 1,
      workspaces: [],
      preferences: { maxActiveHosts: 4, closeToTray: false },
      windowBounds: { x: -32000, y: -32000, width: 160, height: 28 },
    }),
    "utf8",
  );
  const recovered = await WorkspaceRegistry.open(legacyDir);
  assert.deepEqual(recovered.getWindowBounds(), { width: 1360, height: 860 });
});

test("AssetServer reverse proxy enforces header allowlist and tears down aborted SSE streams cleanly (UI-2, UI-9)", async (t) => {
  let activeUpstreamRes = null;
  const upstream = createServer((req, res) => {
    if (req.url === "/api/ui/headers") {
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "public, max-age=999999",
        "x-content-type-options": "text/html",
        "referrer-policy": "unsafe-url",
        "content-security-policy": "default-src *",
        "set-cookie": "session=hijack",
        "x-evil-header": "should-be-stripped",
        "x-may-ui-status": "1",
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === "/api/ui/events") {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      res.write(": connected\n\n");
      activeUpstreamRes = res;
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolveListen) => upstream.listen(0, "127.0.0.1", resolveListen));
  t.after(() => new Promise((resolveClose) => upstream.close(() => resolveClose())));

  const upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;
  const assetServer = await startDesktopAssetServer({
    resolveTarget: (id) =>
      id === "ws-1" ? { workspaceId: "ws-1", url: upstreamUrl, token: "t".repeat(32), hostId: "h1" } : undefined,
  });
  t.after(() => assetServer.close());

  const headers = { authorization: `Bearer ${assetServer.sessionToken}` };

  // 1. Upstream cannot override security headers or smuggle arbitrary headers
  const headerRes = await fetch(`${assetServer.url}/hosts/ws-1/api/ui/headers`, { headers });
  assert.equal(headerRes.status, 200);
  assert.equal(headerRes.headers.get("cache-control"), "no-store");
  assert.equal(headerRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(headerRes.headers.get("referrer-policy"), "no-referrer");
  assert.match(headerRes.headers.get("content-security-policy") ?? "", /script-src 'self'/u);
  assert.equal(headerRes.headers.get("set-cookie"), null);
  assert.equal(headerRes.headers.get("x-evil-header"), null);
  assert.equal(headerRes.headers.get("x-may-ui-status"), "1");

  // 2. Abrupt upstream SSE destroy immediately terminates client reader instead of hanging
  const sseRes = await fetch(`${assetServer.url}/hosts/ws-1/api/ui/events`, { headers });
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body.getReader();
  const first = await reader.read();
  assert.equal(first.done, false);
  await until(t, () => activeUpstreamRes !== null);

  activeUpstreamRes.destroy();
  let streamEnded = false;
  try {
    const next = await reader.read();
    streamEnded = next.done === true;
  } catch {
    streamEnded = true;
  }
  assert.equal(streamEnded, true, "Client SSE stream must end promptly when upstream aborts");
});

test("HostSupervisor spawn spec handles Windows .cmd safely and startup timeout preserves error state (UI-4)", async (t) => {
  // 1. Cross-platform spawn spec resolution
  const jsSpec = resolveHostSpawnSpec({
    binary: "C:\\app\\bin.js",
    baseArgs: ["--ui", "web"],
    token: "tok",
    useElectronNode: true,
    platform: "win32",
  });
  assert.equal(jsSpec.command, process.execPath);
  assert.equal(jsSpec.env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(jsSpec.detached, false);

  const linuxSpec = resolveHostSpawnSpec({
    binary: "/usr/local/bin/maybecode",
    baseArgs: ["--ui", "web"],
    token: "tok",
    useElectronNode: false,
    platform: "linux",
  });
  assert.equal(linuxSpec.command, "/usr/local/bin/maybecode");
  assert.equal(linuxSpec.detached, true);

  const winExeSpec = resolveHostSpawnSpec({
    binary: "C:\\tools\\maybecode.exe",
    baseArgs: ["--ui", "web"],
    token: "tok",
    useElectronNode: false,
    platform: "win32",
  });
  assert.equal(winExeSpec.command, "C:\\tools\\maybecode.exe");
  assert.equal(winExeSpec.windowsVerbatimArguments, undefined);

  const winCmdSpec = resolveHostSpawnSpec({
    binary: "maybecode",
    baseArgs: ["--ui", "web", "C:\\work\\a & b\\%TEMP%"],
    token: "tok",
    useElectronNode: false,
    platform: "win32",
    env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
  });
  assert.equal(winCmdSpec.command, "C:\\Windows\\System32\\cmd.exe");
  assert.equal(winCmdSpec.windowsVerbatimArguments, true);
  assert.deepEqual(winCmdSpec.args.slice(0, 4), ["/d", "/v:off", "/s", "/c"]);
  assert.ok(winCmdSpec.args[4].includes("^%"), "Percent signs must be escaped against cmd.exe env expansion");
  assert.throws(() => formatWindowsCmdCommand("maybecode", ["bad\narg"]), /非法控制字符/u);
  assert.throws(() => formatWindowsCmdCommand("maybecode", ['a"&calc']), /非法控制字符或引号/u);
  assert.throws(() => formatWindowsCmdCommand('bad"bin.cmd', ["--ui", "web"]), /非法控制字符或引号/u);

  // 2. Startup timeout preserves status === "error" even after child exits
  const root = await createTestDirectory(t, "maybecode-desktop/startup-timeout");
  const wsDir = join(root, "hang-ws");
  const hangBin = join(root, "hang-host.mjs");
  await mkdir(wsDir, { recursive: true });
  await writeFile(hangBin, "process.stdin.resume(); process.stdin.once('end', () => process.exit(0));\n", "utf8");

  const supervisor = new HostSupervisor({
    resolveBinary: () => hangBin,
    useElectronNode: false,
    startupTimeoutMs: 250,
    shutdownTimeoutMs: 500,
  });
  t.after(() => supervisor.stopAll());

  await assert.rejects(
    () =>
      supervisor.ensureStarted({
        id: "ws-hang",
        name: "hang-ws",
        path: wsDir,
        kind: "managed",
        createdAt: 1,
        lastOpenedAt: 1,
      }),
    /启动超时/u,
  );
  // Wait for serialized stopRecord teardown to finish; summary must retain error status & message
  await until(t, () => {
    const summary = supervisor.listSummaries().find((item) => item.workspaceId === "ws-hang");
    return summary?.status === "error" && (summary.error ?? "").includes("启动超时");
  });
  await supervisor.stopAll();
});

test("createTrayIconPng encodes valid RGBA PNG buffers for standard and macOS template icons (UI-5)", () => {
  for (const [label, options, expectedSize] of [
    ["standard-16", { size: 16, template: false }, 16],
    ["template-32", { size: 32, template: true }, 32],
  ]) {
    const png = createTrayIconPng(options);
    assert.deepEqual(png.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), `${label}: PNG signature`);
    assert.equal(png.subarray(12, 16).toString("ascii"), "IHDR");
    assert.equal(png.readUInt32BE(16), expectedSize);
    assert.equal(png.readUInt32BE(20), expectedSize);
    assert.equal(png[24], 8);
    assert.equal(png[25], 6);

    const idatOffset = 8 + 4 + 4 + 13 + 4;
    const idatLength = png.readUInt32BE(idatOffset);
    assert.equal(png.subarray(idatOffset + 4, idatOffset + 8).toString("ascii"), "IDAT");
    const raw = inflateSync(png.subarray(idatOffset + 8, idatOffset + 8 + idatLength));
    assert.equal(raw.length, expectedSize * (1 + expectedSize * 4));
    let opaquePixels = 0;
    for (let y = 0; y < expectedSize; y += 1) {
      const row = y * (1 + expectedSize * 4);
      for (let x = 0; x < expectedSize; x += 1) {
        if (raw[row + 1 + x * 4 + 3] === 255) opaquePixels += 1;
      }
    }
    assert.ok(opaquePixels > 0, `${label}: must contain visible opaque pixels`);
  }
});

test("RuntimeMonitor uses /api/ui/status, updates renamed workspace notification titles and clears stale state on 401/disconnect (UI-12, XAPP-2)", async (t) => {
  const root = await createTestDirectory(t, "maybecode-desktop/monitor-status");
  const store = new InMemorySessionStore();
  const definition = defineAgent({
    model: {
      async *stream() {
        yield {
          type: "response.completed",
          message: {
            role: "assistant",
            content: [],
            toolCalls: [{ id: "call-1", name: "gated", input: {} }],
          },
        };
      },
    },
    tools: [
      {
        name: "gated",
        description: "Gated tool",
        inputSchema: { type: "object", properties: {} },
        execute: () => "ok",
      },
    ],
    permissionPolicy: () => "ask",
    sessionHistory: false,
    requestRecording: "off",
  });
  const app = await AgentWorkspace.open({
    workspace: root,
    store,
    catalog: new InMemorySessionCatalog(),
    openApplication: (selection) => definition.open({ ...selection, store }),
  });
  let workspaceReads = 0;
  const host = new ApplicationUiHost(app, {
    product: { id: "maybecode", title: "Status Host", subtitle: "", resourceKind: "session", suggestions: [] },
    workspace: () => {
      workspaceReads += 1;
      return undefined;
    },
  });
  const token = "monitor-status-token-0123456789abcde";
  const server = await startUiServer({ host, token, port: 0, assets: new Map(), close: () => host.close() });
  t.after(() => server.close());

  const notifications = [];
  const monitor = new RuntimeMonitor({
    onMetaChange: () => undefined,
    onNotify: (payload) => notifications.push(payload),
  });
  t.after(() => monitor.stopAll());

  const target = { workspaceId: "ws-m", url: server.url, token, hostId: host.hostId };
  monitor.sync(
    [{ id: "ws-m", name: "old-name", path: root, kind: "managed", createdAt: 1, lastOpenedAt: 1 }],
    () => target,
  );
  await until(t, () => monitor.getMeta("ws-m") !== undefined);

  // Rename workspace via sync() — live watch entry MUST pick up the new name for future notifications
  monitor.sync(
    [{ id: "ws-m", name: "renamed-ws", path: root, kind: "managed", createdAt: 1, lastOpenedAt: 1 }],
    () => target,
  );

  // Trigger approval
  const snap = await host.snapshot();
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  await fetch(`${server.url}/api/ui/commands`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      version: 1,
      hostId: snap.hostId,
      requestId: "req-rename-notify",
      name: "message.submit",
      targetId: snap.selectedId,
      expectedActiveId: snap.activeId,
      args: { text: "trigger approval" },
    }),
  });
  await until(t, () => notifications.some((n) => n.workspaceId === "ws-m"));
  assert.ok(notifications[0].title.startsWith("renamed-ws"), `Expected updated title, got: ${notifications[0].title}`);
  assert.equal(workspaceReads, 1, "RuntimeMonitor must use /api/ui/status instead of snapshot/workspace()");

  // Test 401 disconnect clears stale activeRun/pendingApprovals and marks disconnected
  let return401 = false;
  const authSockets = new Set();
  const authServer = createServer((req, res) => {
    if (return401) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    if (req.url === "/api/ui/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "x-may-ui-status": "1" });
      res.write(": connected\n\n");
      authSockets.add(res);
      req.once("close", () => authSockets.delete(res));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        version: 1,
        hostId: "auth-host",
        revision: 1,
        activeRun: true,
        interactionIds: ["appr-1"],
      }),
    );
  });
  await new Promise((resolveListen) => authServer.listen(0, "127.0.0.1", resolveListen));
  t.after(async () => {
    for (const sock of authSockets) sock.end();
    await new Promise((resolveClose) => authServer.close(() => resolveClose()));
  });

  let metaChanges = 0;
  const authMonitor = new RuntimeMonitor({
    onMetaChange: () => {
      metaChanges += 1;
    },
    onNotify: () => undefined,
  });
  t.after(() => authMonitor.stopAll());

  authMonitor.sync(
    [{ id: "ws-auth", name: "auth-ws", path: root, kind: "attached", createdAt: 1, lastOpenedAt: 1 }],
    () => ({
      workspaceId: "ws-auth",
      url: `http://127.0.0.1:${authServer.address().port}`,
      token,
      hostId: "auth-host",
    }),
  );
  await until(t, () => authMonitor.getMeta("ws-auth")?.pendingApprovals === 1);

  return401 = true;
  for (const sock of authSockets) sock.write('event: invalidate\ndata: {"revision":2}\n\n');
  await until(t, () => authMonitor.getMeta("ws-auth")?.disconnected === true);
  assert.equal(authMonitor.getMeta("ws-auth")?.activeRun, false);
  assert.equal(authMonitor.getMeta("ws-auth")?.pendingApprovals, 0);
  assert.ok(metaChanges >= 2);
});

test("resolveSafeDroppedPaths blocks UNC and Windows device paths while resolving local files (UI-15)", async (t) => {
  const root = await createTestDirectory(t, "maybecode-desktop/path-guard");
  const localFile = join(root, "notes.txt");
  await writeFile(localFile, "ok\n", "utf8");

  assert.equal(isBlockedUncOrDevicePath("\\\\127.0.0.1\\c$\\secret"), true);
  assert.equal(isBlockedUncOrDevicePath("//evil.example/share/file"), true);
  assert.equal(isBlockedUncOrDevicePath("\\\\?\\C:\\Windows\\win.ini"), true);
  assert.equal(isBlockedUncOrDevicePath("\\\\.\\pipe\\test"), true);
  assert.equal(isBlockedUncOrDevicePath("bad\0path"), true);
  assert.equal(isBlockedUncOrDevicePath(localFile), false);

  const resolved = await resolveSafeDroppedPaths([
    "\\\\127.0.0.1\\c$\\secret",
    "//evil.example/share/file",
    "\\\\?\\C:\\Windows\\win.ini",
    localFile,
  ]);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0]?.path, localFile);
  assert.equal(resolved[0]?.name, "notes.txt");
  assert.equal(resolved[0]?.isDirectory, false);
});

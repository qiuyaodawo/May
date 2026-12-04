import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createTestDirectory, until } from "@sortedyuan/test-support";
import { AgentWorkspace, defineAgent } from "@sortedyuan/may";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { InMemorySessionCatalog } from "@sortedyuan/may/session";
import { ApplicationUiHost } from "@sortedyuan/ui-client/application";
import { startUiServer } from "@sortedyuan/ui-client/server";
import { startDesktopAssetServer } from "../dist/main/asset-server.js";
import { AttachManager } from "../dist/main/attach-manager.js";
import { HostSupervisor } from "../dist/main/host-supervisor.js";
import { RuntimeMonitor } from "../dist/main/runtime-monitor.js";

const FIXTURE_HOST_BIN = fileURLToPath(new URL("./fixtures/fixture-host.mjs", import.meta.url));

test(
  "HostSupervisor, AssetServer proxy, idle-only LRU eviction, concurrency, graceful shutdown, RuntimeMonitor and AttachManager",
  { timeout: 60_000 },
  async (t) => {
    const root = await createTestDirectory(t, "maybecode-desktop/host-proxy");
    const ws1 = join(root, "project-one");
    const ws2 = join(root, "project-two");
    const shutdownMarker = join(root, "graceful-shutdown.marker");
    await mkdir(ws1, { recursive: true });
    await mkdir(ws2, { recursive: true });

    const prevMarkerEnv = process.env.MAYBECODE_SHUTDOWN_MARKER;
    process.env.MAYBECODE_SHUTDOWN_MARKER = shutdownMarker;
    t.after(() => {
      if (prevMarkerEnv === undefined) delete process.env.MAYBECODE_SHUTDOWN_MARKER;
      else process.env.MAYBECODE_SHUTDOWN_MARKER = prevMarkerEnv;
    });

    let maxHosts = 2;
    const supervisor = new HostSupervisor({
      resolveBinary: () => FIXTURE_HOST_BIN,
      maxActiveHosts: () => maxHosts,
      useElectronNode: false,
      startupTimeoutMs: 20_000,
    });
    const attachManager = new AttachManager();
    const notifications = [];
    let metaChanges = 0;
    const monitor = new RuntimeMonitor({
      onMetaChange: () => {
        metaChanges += 1;
      },
      shouldNotify: (workspaceId) => workspaceId === "ws-1",
      onNotify: (payload) => notifications.push(payload),
    });
    const assetServer = await startDesktopAssetServer({
      resolveTarget: (id) => supervisor.getTarget(id) ?? attachManager.getTarget(id),
    });
    t.after(async () => {
      await monitor.stopAll();
      attachManager.clear();
      await supervisor.stopAll();
      await assetServer.close();
    });

    // 1. Static asset checks, shared change-preview & diff bundle from @sortedyuan/web-ui
    const htmlRes = await fetch(assetServer.url);
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get("content-security-policy") ?? "";
    assert.match(csp, /script-src 'self'/u);
    assert.match(csp, /connect-src 'self'/u);
    for (const path of [
      "/app.css",
      "/desktop.css",
      "/desktop/index.js",
      "/ui/client.js",
      "/webui/index.js",
      "/webui/change-preview.js",
    ]) {
      const res = await fetch(assetServer.url + path);
      assert.equal(res.status, 200, path);
      const body = await res.text();
      assert.ok(!body.includes('from "@sortedyuan/'), `Unrewritten bare specifier in ${path}`);
      assert.ok(!body.includes('from "diff"'), `Unrewritten diff import in ${path}`);
    }
    assert.equal((await fetch(`${assetServer.url}/webui/vendor-diff.js`)).status, 404);

    // 2. Concurrent ensureStarted for same workspace spawns exactly one process & returns identical hostId
    const entry1 = { id: "ws-1", name: "project-one", path: ws1, kind: "managed", createdAt: 1, lastOpenedAt: 1 };
    const [summary1a, summary1b] = await Promise.all([
      supervisor.ensureStarted(entry1),
      supervisor.ensureStarted(entry1),
    ]);
    assert.equal(summary1a.status, "running");
    assert.equal(summary1a.hostId, summary1b.hostId);
    assert.equal(summary1a.proxyPath, "/hosts/ws-1");
    assert.ok(supervisor.readLogs("ws-1").some((line) => line.includes("[ready]")));

    // 3. Reject missing token (401) and foreign Origin (403) on reverse proxy
    assert.equal((await fetch(`${assetServer.url}/hosts/ws-1/api/ui/snapshot`)).status, 401);
    assert.equal(
      (
        await fetch(`${assetServer.url}/hosts/ws-1/api/ui/snapshot`, {
          headers: {
            authorization: `Bearer ${assetServer.sessionToken}`,
            origin: "https://evil.example",
          },
        })
      ).status,
      403,
    );

    const authHeaders = {
      authorization: `Bearer ${assetServer.sessionToken}`,
      "content-type": "application/json",
    };

    // Start monitoring ws-1 in background RuntimeMonitor
    monitor.sync([entry1], (id) => supervisor.getTarget(id));
    await until(t, () => monitor.getMeta("ws-1") !== undefined);
    assert.equal(monitor.getMeta("ws-1")?.pendingApprovals, 0);

    // 4. Trigger pending approval on ws-1 and verify:
    //    (a) RuntimeMonitor detects approval badge & emits notification even when ws-1 is in background
    //    (b) With maxActiveHosts=1, opening ws-2 REFUSES to evict busy ws-1!
    const snapBefore = await (
      await fetch(`${assetServer.url}/hosts/ws-1/api/ui/snapshot`, { headers: authHeaders })
    ).json();
    const approveCmd = await fetch(`${assetServer.url}/hosts/ws-1/api/ui/commands`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        version: 1,
        hostId: snapBefore.hostId,
        requestId: "req-approve-trigger",
        name: "message.submit",
        targetId: snapBefore.selectedId,
        expectedActiveId: snapBefore.activeId,
        args: { text: "please approve-me" },
      }),
    });
    assert.equal(approveCmd.status, 200);

    await until(t, () => (monitor.getMeta("ws-1")?.pendingApprovals ?? 0) === 1);
    assert.ok(metaChanges >= 1);
    assert.ok(notifications.some((n) => n.workspaceId === "ws-1" && n.title.includes("需要确认")));

    maxHosts = 1;
    const entry2 = { id: "ws-2", name: "project-two", path: ws2, kind: "managed", createdAt: 2, lastOpenedAt: 2 };
    await assert.rejects(() => supervisor.ensureStarted(entry2), /活跃工作区宿主已达上限/);
    assert.ok(supervisor.getTarget("ws-1"), "Busy workspace with pending approval must NOT be evicted");

    // Resolve the approval on ws-1 so it finishes and becomes idle
    const pendingSnap = await (
      await fetch(`${assetServer.url}/hosts/ws-1/api/ui/snapshot`, { headers: authHeaders })
    ).json();
    const interactionId = pendingSnap.interactions[0]?.id;
    assert.ok(interactionId);
    const resolveRes = await fetch(`${assetServer.url}/hosts/ws-1/api/ui/commands`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        version: 1,
        hostId: pendingSnap.hostId,
        requestId: "req-approve-allow",
        name: "approval.resolve",
        targetId: pendingSnap.selectedId,
        args: { id: interactionId, decision: "allow" },
      }),
    });
    assert.equal(resolveRes.status, 200);
    await until(
      t,
      () => monitor.getMeta("ws-1")?.activeRun === false && monitor.getMeta("ws-1")?.pendingApprovals === 0,
    );
    assert.ok(notifications.some((n) => n.workspaceId === "ws-1" && n.title.includes("任务已完成")));

    // 5. Now that ws-1 is confirmed idle, starting ws-2 cleanly evicts ws-1 via stdin EOF (graceful shutdown!)
    const summary2 = await supervisor.ensureStarted(entry2);
    assert.equal(summary2.status, "running");
    assert.equal(supervisor.getTarget("ws-1"), undefined, "Idle workspace should be evicted once cap is reached");
    assert.equal((await fetch(`${assetServer.url}/hosts/ws-1/api/ui/snapshot`, { headers: authHeaders })).status, 503);
    assert.equal((await readFile(shutdownMarker, "utf8")).trim(), "graceful-closed");

    // 6. AttachManager rejects non-loopback AND rejects HTTP redirects (never forwards ticket/token!)
    await assert.rejects(() => attachManager.attachLoginUrl("http://example.com:3940/#may-connect=abc"), /回环地址/);
    let redirectTargetsHit = 0;
    const redirectServer = createServer((_req, res) => {
      redirectTargetsHit += 1;
      res.writeHead(307, { location: "http://example.com/steal" });
      res.end();
    });
    await new Promise((resolveListen) => redirectServer.listen(0, "127.0.0.1", resolveListen));
    t.after(() => new Promise((resolveClose) => redirectServer.close(() => resolveClose())));
    const redirectPort = redirectServer.address().port;
    await assert.rejects(
      () => attachManager.attachLoginUrl(`http://127.0.0.1:${redirectPort}/#may-connect=secret-ticket-123`),
      /重定向/,
    );
    await assert.rejects(
      () => attachManager.attachWithToken(`http://127.0.0.1:${redirectPort}`, "token-0123456789abcdef0123456789abcd"),
      /重定向/,
    );
    assert.equal(redirectTargetsHit, 2);

    // 7. AttachManager real browserLogin redemption + detach leaves external host alive
    const extStore = new InMemorySessionStore();
    const extDef = defineAgent({
      model: {
        async *stream() {
          yield {
            type: "response.completed",
            message: { role: "assistant", content: [{ type: "text", text: "external" }] },
          };
        },
      },
      sessionHistory: false,
      requestRecording: "off",
    });
    const extApp = await AgentWorkspace.open({
      workspace: ws1,
      store: extStore,
      catalog: new InMemorySessionCatalog(),
      openApplication: (selection) => extDef.open({ ...selection, store: extStore }),
    });
    const extHost = new ApplicationUiHost(extApp, {
      product: { id: "maybecode", title: "External CLI", subtitle: "Ext", resourceKind: "session", suggestions: [] },
    });
    const extToken = "external-cli-token-0123456789abcdefgh";
    const extServer = await startUiServer({
      host: extHost,
      token: extToken,
      port: 0,
      browserLogin: true,
      assets: new Map(),
      close: () => extHost.close(),
    });
    t.after(() => extServer.close());

    const loginUrl = extServer.createLoginUrl();
    assert.ok(loginUrl);
    const attached = await attachManager.attachLoginUrl(loginUrl);
    assert.equal(attached.workspace.kind, "attached");
    assert.equal(attached.runtime.status, "running");

    const attachedSnap = await fetch(`${assetServer.url}${attached.runtime.proxyPath}/api/ui/snapshot`, {
      headers: authHeaders,
    });
    assert.equal(attachedSnap.status, 200);
    assert.equal((await attachedSnap.json()).product.title, "External CLI");

    assert.equal(attachManager.detach(attached.workspace.id), true);
    assert.equal(attachManager.getTarget(attached.workspace.id), undefined);
    const stillAlive = await fetch(`${extServer.url}/api/ui/snapshot`, {
      headers: { authorization: `Bearer ${extToken}` },
    });
    assert.equal(stillAlive.status, 200);

    // 8. Clean shutdown stops all managed hosts
    await monitor.stopAll();
    await supervisor.stopAll();
    assert.equal(supervisor.listSummaries().length, 0);
  },
);

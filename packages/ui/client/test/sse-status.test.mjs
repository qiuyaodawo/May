import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { until } from "@sortedyuan/test-support";
import { AgentWorkspace, defineAgent } from "@sortedyuan/may";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { InMemorySessionCatalog } from "@sortedyuan/may/session/catalog";
import { ApplicationUiHost } from "../dist/application.js";
import { startUiServer } from "../dist/server.js";
import { UiClient } from "../dist/index.js";

const TOKEN = "sse-status-test-token-0123456789abcd";

test(
  "GET /api/ui/status returns O(1) run/approval status without workspace queries and /api/ui/events avoids idle refresh storms",
  { timeout: 30_000 },
  async (t) => {
    const store = new InMemorySessionStore();
    let modelTurn = 0;
    const definition = defineAgent({
      model: {
        async *stream() {
          modelTurn += 1;
          if (modelTurn === 1) {
            yield {
              type: "response.completed",
              message: {
                role: "assistant",
                content: [],
                toolCalls: [{ id: "tool-1", name: "protected", input: {} }],
              },
            };
            return;
          }
          yield {
            type: "response.completed",
            message: { role: "assistant", content: [{ type: "text", text: "done" }] },
          };
        },
      },
      tools: [
        {
          name: "protected",
          description: "Protected tool",
          inputSchema: { type: "object", properties: {} },
          execute: () => "ok",
        },
      ],
      permissionPolicy: () => "ask",
      sessionHistory: false,
      requestRecording: "off",
    });

    const app = await AgentWorkspace.open({
      workspace: "sse-status-fixture",
      store,
      catalog: new InMemorySessionCatalog(),
      openApplication: (selection) => definition.open({ ...selection, store }),
    });
    let workspaceReads = 0;
    const host = new ApplicationUiHost(app, {
      product: { id: "fixture", title: "Fixture", subtitle: "Status", resourceKind: "session", suggestions: [] },
      workspace: () => {
        workspaceReads += 1;
        return undefined;
      },
    });
    const server = await startUiServer({ host, token: TOKEN, port: 0, assets: new Map(), close: () => host.close() });
    t.after(() => server.close());

    const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

    // 1. /api/ui/status is O(1) and never invokes expensive workspace/git callbacks
    const idleStatusRes = await fetch(`${server.url}/api/ui/status`, { headers });
    assert.equal(idleStatusRes.status, 200);
    const idleStatus = await idleStatusRes.json();
    assert.equal(idleStatus.version, 1);
    assert.equal(idleStatus.hostId, host.hostId);
    assert.equal(idleStatus.activeRun, false);
    assert.deepEqual(idleStatus.interactionIds, []);
    assert.equal(workspaceReads, 0, "/api/ui/status must not trigger workspace() or git subprocesses");

    // 2. /api/ui/events with x-may-ui-mode: status advertises x-may-ui-status: 1 and uses comment-only keepalives
    const controller = new AbortController();
    t.after(() => controller.abort());
    const sseRes = await fetch(`${server.url}/api/ui/events`, {
      headers: { authorization: `Bearer ${TOKEN}`, "x-may-ui-mode": "status" },
      signal: controller.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.equal(sseRes.headers.get("x-may-ui-status"), "1");
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    const firstChunk = await reader.read();
    assert.equal(firstChunk.done, false);
    assert.equal(decoder.decode(firstChunk.value), ": connected\n\n");

    // 2b. Default interactive browser /api/ui/events (no x-may-ui-mode) preserves 2s periodic invalidation for external sync
    const defaultController = new AbortController();
    t.after(() => defaultController.abort());
    const defaultSseRes = await fetch(`${server.url}/api/ui/events`, {
      headers: { authorization: `Bearer ${TOKEN}` },
      signal: defaultController.signal,
    });
    assert.equal(defaultSseRes.status, 200);
    const defaultReader = defaultSseRes.body.getReader();
    const defaultFirst = await defaultReader.read();
    assert.equal(decoder.decode(defaultFirst.value), ": connected\n\n");
    const defaultPeriodic = await defaultReader.read();
    assert.equal(decoder.decode(defaultPeriodic.value), "event: invalidate\ndata: {}\n\n");
    defaultController.abort();
    await defaultReader.cancel().catch(() => undefined);

    // 3. Real mutation pushes event: invalidate with revision and /api/ui/status reflects active approval
    const snap = await host.snapshot();
    const submitRes = await fetch(`${server.url}/api/ui/commands`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        version: 1,
        hostId: snap.hostId,
        requestId: "req-status-approval",
        name: "message.submit",
        targetId: snap.selectedId,
        expectedActiveId: snap.activeId,
        args: { text: "run protected tool" },
      }),
    });
    assert.equal(submitRes.status, 200);

    const pendingStatus = await until(t, async () => {
      const status = await (await fetch(`${server.url}/api/ui/status`, { headers })).json();
      return status.interactionIds.length === 1 ? status : undefined;
    });
    assert.equal(pendingStatus.activeRun, true);
    assert.equal(workspaceReads, 1, "Only the single explicit host.snapshot() should have called workspace()");

    const nextChunk = await reader.read();
    assert.equal(nextChunk.done, false);
    const eventText = decoder.decode(nextChunk.value);
    assert.match(eventText, /event: invalidate\ndata: \{"revision":\d+\}\n\n/u);
    controller.abort();
    await reader.cancel().catch(() => undefined);
  },
);

test(
  "UiClient ignores SSE comment keepalives and stale revisions while refreshing on newer revisions",
  { timeout: 15_000 },
  async (t) => {
    let revision = 5;
    let snapshotRequests = 0;
    const sseSockets = new Set();

    const stubServer = createServer((req, res) => {
      if (req.url === "/api/ui/events") {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          "x-may-ui-status": "1",
        });
        res.write(": connected\n\n");
        sseSockets.add(res);
        req.once("close", () => sseSockets.delete(res));
        return;
      }
      if (req.url?.startsWith("/api/ui/snapshot")) {
        snapshotRequests += 1;
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            version: 1,
            hostId: "stub-host",
            revision,
            product: { id: "stub", title: "Stub", subtitle: "", resourceKind: "session", suggestions: [] },
            resources: [{ id: "s1", kind: "session", title: "Main", status: "idle", updatedAt: 1 }],
            selectedId: "s1",
            activeId: "s1",
            blocks: [],
            interactions: [],
            commands: ["message.submit"],
            panels: [],
            choices: [],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolveListen) => stubServer.listen(0, "127.0.0.1", resolveListen));
    const url = `http://127.0.0.1:${stubServer.address().port}`;
    t.after(async () => {
      for (const sock of sseSockets) sock.end();
      stubServer.closeAllConnections();
      await new Promise((resolveClose) => stubServer.close(() => resolveClose()));
    });

    const client = new UiClient(url);
    t.after(() => client.disconnect());
    await client.connect(TOKEN);
    // connect() performs an initial refresh, and watch() refreshes once upon SSE connect.
    await until(t, () => sseSockets.size === 1 && snapshotRequests >= 2);
    const baselineRequests = snapshotRequests;

    // Comment-only keepalives and stale revision invalidations must NOT trigger snapshot refreshes
    for (const sock of sseSockets) {
      sock.write(": keepalive\n\n");
      sock.write('event: invalidate\ndata: {"revision":5}\n\n');
    }
    await delay(120, undefined, { signal: t.signal });
    assert.equal(
      snapshotRequests,
      baselineRequests,
      "Comment keepalives and stale revisions must not refetch snapshots",
    );

    // Newer revision triggers a single refresh
    revision = 6;
    for (const sock of sseSockets) {
      sock.write('event: invalidate\ndata: {"revision":6}\n\n');
    }
    await until(t, () => client.state.snapshot?.revision === 6);
    assert.equal(snapshotRequests, baselineRequests + 1);
  },
);

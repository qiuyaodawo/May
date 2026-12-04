import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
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
import { HostSupervisor, inspectHostIdle } from "../dist/main/host-supervisor.js";
import { RuntimeMonitor } from "../dist/main/runtime-monitor.js";

const FIXTURE_HOST_BIN = fileURLToPath(new URL("./fixtures/fixture-host.mjs", import.meta.url));

test(
  "inspectHostIdle rejects incomplete or mismatched snapshots and two-phase eviction preserves idle hosts when capacity still cannot be met",
  { timeout: 60_000 },
  async (t) => {
    let payload = {};
    const stubServer = createServer((req, res) => {
      if (req.url === "/api/ui/status") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Not found" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    });
    await new Promise((resolveListen) => stubServer.listen(0, "127.0.0.1", resolveListen));
    t.after(() => new Promise((resolveClose) => stubServer.close(() => resolveClose())));
    const baseUrl = `http://127.0.0.1:${stubServer.address().port}`;
    const target = { workspaceId: "ws-x", url: baseUrl, token: "t".repeat(32), hostId: "host-1" };

    // Empty object `200 {}` must NOT be treated as idle
    payload = {};
    assert.equal(await inspectHostIdle(target), false);

    // Mismatched hostId must NOT be treated as idle
    payload = { version: 1, hostId: "wrong-host", interactions: [], commands: [] };
    assert.equal(await inspectHostIdle(target), false);

    // Non-string command entries must NOT be treated as idle
    payload = { version: 1, hostId: "host-1", interactions: [], commands: [42] };
    assert.equal(await inspectHostIdle(target), false);

    // Malformed interaction entry must NOT be treated as idle
    payload = { version: 1, hostId: "host-1", interactions: [null], commands: [] };
    assert.equal(await inspectHostIdle(target), false);

    // Busy control must NOT be treated as idle
    payload = { version: 1, hostId: "host-1", interactions: [], commands: [], controls: { busy: true } };
    assert.equal(await inspectHostIdle(target), false);

    // Valid idle snapshot returns true
    payload = {
      version: 1,
      hostId: "host-1",
      interactions: [],
      commands: ["message.submit"],
      controls: { busy: false },
    };
    assert.equal(await inspectHostIdle(target), true);

    // Two-phase eviction against 3 REAL hosts (1 genuinely idle + 2 genuinely awaiting approval):
    // lower cap from 3 -> 2, attempt to open 4th -> must reject WITHOUT killing the 1 idle host!
    const root = await createTestDirectory(t, "maybecode-desktop/two-phase-eviction");
    const dirs = [];
    for (const name of ["a", "b", "c", "d"]) {
      const dir = join(root, name);
      await mkdir(dir, { recursive: true });
      dirs.push(dir);
    }
    let cap = 3;
    const supervisor = new HostSupervisor({
      resolveBinary: () => FIXTURE_HOST_BIN,
      maxActiveHosts: () => cap,
      useElectronNode: false,
    });

    try {
      await supervisor.ensureStarted({
        id: "ws-a",
        name: "a",
        path: dirs[0],
        kind: "managed",
        createdAt: 1,
        lastOpenedAt: 1,
      });
      await supervisor.ensureStarted({
        id: "ws-b",
        name: "b",
        path: dirs[1],
        kind: "managed",
        createdAt: 2,
        lastOpenedAt: 2,
      });
      await supervisor.ensureStarted({
        id: "ws-c",
        name: "c",
        path: dirs[2],
        kind: "managed",
        createdAt: 3,
        lastOpenedAt: 3,
      });

      // Trigger real pending approvals on ws-b and ws-c via their real HTTP endpoints
      for (const id of ["ws-b", "ws-c"]) {
        const hostTarget = supervisor.getTarget(id);
        assert.ok(hostTarget);
        const headers = {
          authorization: `Bearer ${hostTarget.token}`,
          "content-type": "application/json",
        };
        const snap = await (await fetch(`${hostTarget.url}/api/ui/snapshot`, { headers })).json();
        const res = await fetch(`${hostTarget.url}/api/ui/commands`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            version: 1,
            hostId: snap.hostId,
            requestId: `busy-${id}`,
            name: "message.submit",
            targetId: snap.selectedId,
            expectedActiveId: snap.activeId,
            args: { text: "please approve-me" },
          }),
        });
        assert.equal(res.status, 200);
        await until(t, async () => {
          const next = await (await fetch(`${hostTarget.url}/api/ui/snapshot`, { headers })).json();
          return next.interactions.length === 1;
        });
      }

      cap = 2;
      await assert.rejects(
        () =>
          supervisor.ensureStarted({
            id: "ws-d",
            name: "d",
            path: dirs[3],
            kind: "managed",
            createdAt: 4,
            lastOpenedAt: 4,
          }),
        /活跃工作区宿主已达上限/,
      );
      assert.ok(
        supervisor.getTarget("ws-a"),
        "Idle host ws-a must remain alive when total evictable capacity is insufficient",
      );
      assert.ok(supervisor.getTarget("ws-b"));
      assert.ok(supervisor.getTarget("ws-c"));
    } finally {
      await supervisor.stopAll();
    }
  },
);

test(
  "RuntimeMonitor notifies when a real sequential approval replaces an earlier approval within the SSE coalesce window and ignores malformed snapshots",
  { timeout: 30_000 },
  async (t) => {
    const root = await createTestDirectory(t, "maybecode-desktop/runtime-monitor-real");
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
                toolCalls: [{ id: "step-1-call", name: "step_tool", input: { step: "A" } }],
              },
            };
            return;
          }
          if (modelTurn === 2) {
            yield {
              type: "response.completed",
              message: {
                role: "assistant",
                content: [],
                toolCalls: [{ id: "step-2-call", name: "step_tool", input: { step: "B" } }],
              },
            };
            return;
          }
          yield {
            type: "response.completed",
            message: { role: "assistant", content: [{ type: "text", text: "all done" }] },
          };
        },
      },
      tools: [
        {
          name: "step_tool",
          description: "Protected step tool",
          inputSchema: { type: "object", properties: { step: { type: "string" } } },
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
    const host = new ApplicationUiHost(app, {
      product: {
        id: "maybecode",
        title: "Sequential Approvals",
        subtitle: "Real",
        resourceKind: "session",
        suggestions: [],
      },
    });
    const token = "monitor-real-token-0123456789abcdefgh";
    const server = await startUiServer({
      host,
      token,
      port: 0,
      assets: new Map(),
      close: () => host.close(),
    });

    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const notifications = [];
    const observedApprovalCounts = [];
    const monitor = new RuntimeMonitor({
      onMetaChange: () => {
        const count = monitor.getMeta("ws-seq")?.pendingApprovals;
        if (count !== undefined) observedApprovalCounts.push(count);
      },
      onNotify: (payload) => notifications.push(payload),
    });

    try {
      // Trigger real approval A before starting RuntimeMonitor so its baseline is pendingApprovals === 1 (approval A)
      const initialSnap = await (await fetch(`${server.url}/api/ui/snapshot`, { headers })).json();
      const submitRes = await fetch(`${server.url}/api/ui/commands`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          version: 1,
          hostId: initialSnap.hostId,
          requestId: "req-two-approvals",
          name: "message.submit",
          targetId: initialSnap.selectedId,
          expectedActiveId: initialSnap.activeId,
          args: { text: "run two protected steps" },
        }),
      });
      assert.equal(submitRes.status, 200);

      const snapA = await until(t, async () => {
        const snap = await (await fetch(`${server.url}/api/ui/snapshot`, { headers })).json();
        return snap.interactions.length === 1 ? snap : undefined;
      });
      const approvalAId = snapA.interactions[0].id;

      const ws = { id: "ws-seq", name: "seq-project", path: root, kind: "managed", createdAt: 1, lastOpenedAt: 1 };
      const target = { workspaceId: "ws-seq", url: server.url, token, hostId: host.hostId };
      monitor.sync([ws], () => target);
      await until(t, () => monitor.getMeta("ws-seq")?.pendingApprovals === 1);
      assert.equal(notifications.length, 0, "Initial snapshot establishes baseline without spurious notification");

      // Approve A -> real agent immediately executes step_tool A and enters real approval B (count stays 1 -> 1 within 120ms SSE coalesce!)
      const allowARes = await fetch(`${server.url}/api/ui/commands`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          version: 1,
          hostId: snapA.hostId,
          requestId: "req-allow-a",
          name: "approval.resolve",
          targetId: snapA.selectedId,
          args: { id: approvalAId, decision: "allow" },
        }),
      });
      assert.equal(allowARes.status, 200);

      const snapB = await until(t, async () => {
        const snap = await (await fetch(`${server.url}/api/ui/snapshot`, { headers })).json();
        return snap.interactions.length === 1 && snap.interactions[0].id !== approvalAId ? snap : undefined;
      });
      assert.notEqual(snapB.interactions[0].id, approvalAId);

      await until(t, () => notifications.some((n) => n.workspaceId === "ws-seq" && n.title.includes("需要确认")));
      assert.equal(monitor.getMeta("ws-seq")?.pendingApprovals, 1);
      assert.deepEqual(
        observedApprovalCounts,
        [1],
        "Approval count stayed 1 -> 1 across approval A -> B transition (never dipped to 0)",
      );

      // Verify RuntimeMonitor refuses to overwrite valid approval state on a malformed snapshot containing interactions: [null]
      let snapshotCount = 0;
      const sseSockets = new Set();
      const faultServer = createServer((req, res) => {
        if (req.url === "/api/ui/events") {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
          res.write(": ok\n\n");
          sseSockets.add(res);
          req.once("close", () => sseSockets.delete(res));
          return;
        }
        snapshotCount += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify(
            snapshotCount === 2
              ? { version: 1, hostId: "fault-host", interactions: [null], commands: [] }
              : {
                  version: 1,
                  hostId: "fault-host",
                  interactions: [{ id: "appr-keep" }],
                  commands: ["run.cancel"],
                  controls: { busy: true },
                },
          ),
        );
      });
      await new Promise((resolveListen) => faultServer.listen(0, "127.0.0.1", resolveListen));
      const faultPort = faultServer.address().port;
      const faultNotifications = [];
      const faultMonitor = new RuntimeMonitor({
        onMetaChange: () => undefined,
        onNotify: (payload) => faultNotifications.push(payload),
      });
      try {
        const faultWs = { id: "ws-fault", name: "fault", path: root, kind: "managed", createdAt: 1, lastOpenedAt: 1 };
        faultMonitor.sync([faultWs], () => ({
          workspaceId: "ws-fault",
          url: `http://127.0.0.1:${faultPort}`,
          token,
          hostId: "fault-host",
        }));
        await until(
          t,
          () => snapshotCount >= 1 && faultMonitor.getMeta("ws-fault")?.pendingApprovals === 1 && sseSockets.size === 1,
        );
        for (const sock of sseSockets) sock.write("data: malformed\n\n");
        await until(t, () => snapshotCount >= 2);
        assert.equal(
          faultMonitor.getMeta("ws-fault")?.pendingApprovals,
          1,
          "Malformed snapshot must not reset approval count",
        );
        for (const sock of sseSockets) sock.write("data: valid-again\n\n");
        await until(t, () => snapshotCount >= 3);
        assert.equal(faultMonitor.getMeta("ws-fault")?.pendingApprovals, 1);
        assert.equal(
          faultNotifications.length,
          0,
          "Malformed snapshot must not clear state or cause duplicate notification",
        );
      } finally {
        await faultMonitor.stopAll();
        for (const sock of sseSockets) sock.end();
        await new Promise((resolveClose) => faultServer.close(() => resolveClose()));
      }
    } finally {
      await monitor.stopAll();
      await server.close();
    }
  },
);

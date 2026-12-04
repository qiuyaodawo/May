import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { inspectHostIdle } from "../dist/main/host-supervisor.js";
import {
  countOtherPendingApprovals,
  formatBadgeCount,
  workspaceDotClass,
  workspaceStatusLabel,
} from "../dist/renderer/workspace-switcher-model.js";

test("workspace-switcher-model formats status labels, dot classes, and badge counts", () => {
  assert.equal(workspaceStatusLabel(undefined), "未启动");
  assert.equal(workspaceStatusLabel({ workspaceId: "1", status: "starting" }), "宿主启动中");
  assert.equal(workspaceStatusLabel({ workspaceId: "1", status: "error", error: "boom" }), "错误：boom");
  assert.equal(workspaceStatusLabel({ workspaceId: "1", status: "running", pendingApprovals: 2 }), "待确认 (2)");
  assert.equal(workspaceStatusLabel({ workspaceId: "1", status: "running", activeRun: true }), "运行中");
  assert.equal(workspaceStatusLabel({ workspaceId: "1", status: "running" }), "已连接");

  assert.equal(workspaceDotClass({ workspaceId: "1", status: "running", pendingApprovals: 1 }), "ws-dot status-warn");
  assert.equal(
    workspaceDotClass({ workspaceId: "1", status: "running", activeRun: true }),
    "ws-dot status-running is-busy",
  );
  assert.equal(workspaceDotClass({ workspaceId: "1", status: "error" }), "ws-dot status-error");
  assert.equal(workspaceDotClass(undefined), "ws-dot status-stopped");

  const workspaces = [
    { id: "a", name: "A", path: "/a", kind: "managed", createdAt: 1, lastOpenedAt: 1 },
    { id: "b", name: "B", path: "/b", kind: "managed", createdAt: 2, lastOpenedAt: 2 },
    { id: "c", name: "C", path: "/c", kind: "managed", createdAt: 3, lastOpenedAt: 3 },
  ];
  const runtimes = new Map([
    ["a", { workspaceId: "a", status: "running", pendingApprovals: 2 }],
    ["b", { workspaceId: "b", status: "running", pendingApprovals: 4 }],
    ["c", { workspaceId: "c", status: "running", pendingApprovals: 7 }],
  ]);
  assert.equal(countOtherPendingApprovals(workspaces, runtimes, "a"), 11);
  assert.equal(formatBadgeCount(11), "9+");
  assert.equal(formatBadgeCount(3), "3");
});

test("inspectHostIdle prefers lightweight GET /api/ui/status and falls back to /api/ui/snapshot only on 404", async (t) => {
  const hits = [];
  let statusCode = 200;
  let statusPayload = { version: 1, hostId: "h-1", activeRun: false, interactionIds: [] };
  let snapshotPayload = {
    version: 1,
    hostId: "h-1",
    interactions: [],
    commands: ["message.submit"],
    controls: { busy: false },
  };

  const server = createServer((req, res) => {
    hits.push(req.url);
    if (req.url === "/api/ui/status") {
      res.writeHead(statusCode, { "content-type": "application/json" });
      res.end(JSON.stringify(statusPayload));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(snapshotPayload));
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  t.after(() => new Promise((resolveClose) => server.close(() => resolveClose())));
  const target = {
    workspaceId: "ws-1",
    url: `http://127.0.0.1:${server.address().port}`,
    token: "t".repeat(32),
    hostId: "h-1",
  };

  assert.equal(await inspectHostIdle(target), true);
  assert.deepEqual(hits, ["/api/ui/status"]);

  statusPayload = { version: 1, hostId: "h-1", activeRun: true, interactionIds: [] };
  assert.equal(await inspectHostIdle(target), false);

  statusPayload = { version: 1, hostId: "h-1", activeRun: false, interactionIds: ["appr-1"] };
  assert.equal(await inspectHostIdle(target), false);

  statusPayload = { version: 1, hostId: "wrong-host", activeRun: false, interactionIds: [] };
  assert.equal(await inspectHostIdle(target), false);

  statusCode = 404;
  hits.length = 0;
  assert.equal(await inspectHostIdle(target), true);
  assert.deepEqual(hits, ["/api/ui/status", "/api/ui/snapshot"]);

  snapshotPayload = {
    version: 1,
    hostId: "h-1",
    interactions: [],
    commands: ["run.cancel"],
    controls: { busy: false },
  };
  assert.equal(await inspectHostIdle(target), false);
});

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import { createGlobTool, createGrepTool, createReadTool, createWriteTool } from "@sortedyuan/coding-tools";
import { FilePermissionRuleStore } from "@sortedyuan/may/permissions/file-store";
import { AgentGateway } from "../dist/gateway.js";
import { createGatewayPermissionPolicy } from "../dist/gateway-adapters.js";
import { GatewayAuth } from "../dist/gateway-auth.js";
import { parse, uiCommand } from "../dist/gateway-command-line.js";
import { readGatewayConfiguration, withGatewayConfiguration } from "../dist/gateway-config.js";
import { formatLiteralTaskInput } from "../dist/gateway-input.js";
import { gatewaySettings } from "../dist/gateway-settings.js";
import { startGatewayServer } from "../dist/plugins/web-api.js";
import { runMaybeClaw } from "../dist/run.js";

const operator = { kind: "operator", id: "control" };

function toolContext() {
  return {
    runId: "run_1",
    step: 1,
    toolCallId: "call_1",
    idempotencyKey: "run_1:1:call_1",
    signal: new AbortController().signal,
    report() {},
  };
}

test("APPS-1: task submission treats leading slash prompts literally and rejects invalid agent IDs", async (t) => {
  assert.equal(formatLiteralTaskInput("/approve 123 --persistent"), "-- /approve 123 --persistent");
  assert.equal(formatLiteralTaskInput("/etc/hosts", "code"), "@code -- /etc/hosts");
  assert.throws(() => formatLiteralTaskInput("hi", "a /approve 123"), /Invalid agent ID/u);
  assert.throws(
    () => parse(["task", "submit", "hi", "--session", "s1", "--agent", "a /approve 1"]),
    /Invalid agent ID/u,
  );

  const cmd = await uiCommand(parse(["task", "submit", "/approve 123", "--session", "s1"]), "host-1");
  assert.equal(cmd.args.text, "-- /approve 123");

  const directory = await realpath(await createTestDirectory(t, "maybeclaw/apps1"));
  const password = randomBytes(24).toString("base64url");
  const configuration = {
    providers: {},
    models: {},
    apps: {
      maybeclaw: {
        version: 2,
        server: { auth: { password } },
        agents: [{ id: "code", adapter: "may" }],
      },
    },
  };
  const configPath = join(directory, "config.json");
  await writeFile(configPath, JSON.stringify(configuration));
  const gateway = new AgentGateway({ directory, configPath, settings: gatewaySettings(configuration) });
  let server;
  try {
    server = await startGatewayServer({ gateway, port: 0 });
    const login = await fetch(`${server.url}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const { token } = await login.json();
    const session = gateway.createSession(operator, "literal-test", ["code"]);

    const injectedAgent = await fetch(`${server.url}/api/v2/tasks`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        sessionId: session.id,
        agent: "code /session delete " + session.id + " --confirm",
        prompt: "hello",
        requestId: "inject-agent",
      }),
    });
    assert.equal(injectedAgent.status, 400);
    assert.equal(gateway.sessions(operator).length, 1);

    const slashPrompt = await fetch(`${server.url}/api/v2/tasks`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        sessionId: session.id,
        prompt: `/session delete ${session.id} --confirm`,
        requestId: "literal-slash",
      }),
    });
    // Must NOT delete the session; either accepted as task or fails on adapter model resolution, never executes /session delete.
    assert.notEqual(slashPrompt.status, 200);
    assert.equal(gateway.sessions(operator).length, 1);
  } finally {
    if (server) await server.close();
    await gateway.close();
  }
});

test("APPS-3: gateway permission policy blocks case-variant rules paths and grep/glob access", async (t) => {
  const directory = await realpath(await createTestDirectory(t, "maybeclaw/apps3"));
  const workspace = join(directory, "workspace");
  await mkdir(workspace);
  const store = await FilePermissionRuleStore.open({ path: join(directory, "permission-rules.json") });
  let hiddenStore;
  try {
    const policy = createGatewayPermissionPolicy(
      {
        directory,
        agent: {
          id: "writer",
          adapter: "may",
          readDirectory: directory,
          permissions: { read: "allow", write: "allow", edit: "allow", grep: "allow", glob: "allow" },
        },
        permissionRuleStore: store,
      },
      () => JSON.stringify(["operator", "control"]),
    );

    for (const tool of [createReadTool({ cwd: directory }), createWriteTool({ cwd: directory })]) {
      for (const path of ["Permission-Rules.json", "PERMISSION-RULES.JSON.lock", "Permission-Rules.json.tmp"]) {
        assert.equal(await policy({ tool, input: { path }, context: toolContext() }), "deny");
      }
    }
    const grep = createGrepTool({ cwd: directory });
    const glob = createGlobTool({ cwd: directory });
    assert.equal(await policy({ tool: grep, input: { pattern: "allow" }, context: toolContext() }), "deny");
    assert.equal(
      await policy({ tool: grep, input: { pattern: "allow", path: "Permission-Rules.json" }, context: toolContext() }),
      "deny",
    );
    assert.equal(await policy({ tool: glob, input: { pattern: "*" }, context: toolContext() }), "deny");
    assert.equal(
      (await policy({ tool: grep, input: { pattern: "ok", path: "workspace" }, context: toolContext() })).decision,
      "allow",
    );

    // Hidden rules directory under readDirectory also blocks basename-only and ././ glob sweeps.
    const hiddenDir = join(directory, ".hidden-rules");
    await mkdir(hiddenDir);
    hiddenStore = await FilePermissionRuleStore.open({ path: join(hiddenDir, "permission-rules.json") });
    const hiddenPolicy = createGatewayPermissionPolicy(
      {
        directory: hiddenDir,
        agent: {
          id: "writer",
          adapter: "may",
          readDirectory: directory,
          permissions: { glob: "allow" },
        },
        permissionRuleStore: hiddenStore,
      },
      () => JSON.stringify(["operator", "control"]),
    );
    assert.equal(
      await hiddenPolicy({
        tool: glob,
        input: { pattern: "permission-rules.json", includeHidden: true },
        context: toolContext(),
      }),
      "deny",
    );
    assert.equal(
      await hiddenPolicy({
        tool: glob,
        input: { pattern: "././.hidden-rules/**", includeHidden: true },
        context: toolContext(),
      }),
      "deny",
    );
    assert.equal(
      (
        await hiddenPolicy({
          tool: glob,
          input: { pattern: ".github/**", includeHidden: true },
          context: toolContext(),
        })
      ).decision,
      "allow",
    );
  } finally {
    if (hiddenStore) await hiddenStore.close();
    await store.close();
  }
});

test("APPS-4: unauthenticated requests fail fast and concurrent refreshes coalesce safely", async (t) => {
  const directory = await realpath(await createTestDirectory(t, "maybeclaw/apps4"));
  const password = randomBytes(24).toString("base64url");
  const configuration = {
    providers: {},
    models: {},
    apps: {
      maybeclaw: {
        version: 2,
        server: { auth: { password } },
        agents: [{ id: "code", adapter: "may" }],
      },
    },
  };
  const configPath = join(directory, "config.json");
  await writeFile(configPath, JSON.stringify(configuration));
  const gateway = new AgentGateway({ directory, configPath, settings: gatewaySettings(configuration) });
  let server;
  let auth;
  try {
    server = await startGatewayServer({ gateway, port: 0 });
    // Corrupt config.json: request WITHOUT Bearer header must still return 401 (never touching config.json).
    const saved = await readFile(configPath, "utf8");
    await writeFile(configPath, "{");
    const unauthenticated = await fetch(`${server.url}/api/v2/sessions`);
    assert.equal(unauthenticated.status, 401);
    // Request WITH Bearer header still triggers refresh and reports 503 on broken config.
    const withBearer = await fetch(`${server.url}/api/v2/sessions`, {
      headers: { authorization: "Bearer invalid-token" },
    });
    assert.equal(withBearer.status, 503);

    await writeFile(configPath, saved);
    auth = await GatewayAuth.open(configPath);
    const first = auth.refresh();
    const coalesced = auth.refresh();
    assert.equal(first, coalesced);
    await first;

    // Shared reader preserves FIFO read-after-write ordering with withGatewayConfiguration.
    const order = [];
    const read1 = readGatewayConfiguration(configPath, () => {
      order.push("read1");
    });
    const write1 = withGatewayConfiguration(configPath, async () => {
      order.push("write1");
    });
    const read2 = readGatewayConfiguration(configPath, () => {
      order.push("read2");
    });
    await Promise.all([read1, write1, read2]);
    assert.deepEqual(order, ["read1", "write1", "read2"]);

    const inFlight = auth.refresh();
    const closedAuth = auth;
    auth = undefined;
    await closedAuth.close();
    await inFlight.catch(() => undefined);
    await assert.rejects(closedAuth.refresh(), /认证服务已关闭/u);
  } finally {
    if (auth) await auth.close();
    if (server) await server.close();
    await gateway.close();
  }
});

test("APPS-7: initial setup opens 0o600 launchPath instead of passing initialize token in argv", async (t) => {
  const directory = await realpath(await createTestDirectory(t, "maybeclaw/apps7"));
  const configPath = join(directory, "config.json");
  await writeFile(
    configPath,
    JSON.stringify({ providers: {}, models: {}, apps: { maybeclaw: { version: 2, agents: [] } } }),
  );
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const controller = new AbortController();
  let openedTarget = "";
  const ready = once(stdout, "data", { signal: AbortSignal.timeout(10_000) });
  const work = runMaybeClaw(["--config", configPath, "--data-directory", join(directory, "state"), "--port", "0"], {
    stdout,
    stderr,
    signal: controller.signal,
    openUrl: async (target) => {
      openedTarget = target;
      controller.abort();
    },
  });
  try {
    const [chunk] = await ready;
    const info = JSON.parse(chunk.toString("utf8"));
    assert.equal(await work, 0);
    assert.equal(openedTarget, info.initializationFile);
    assert.ok(!openedTarget.includes("#initialize="), "openUrl must not receive the raw initialize token");
  } finally {
    controller.abort();
    await work;
    stdout.destroy();
    stderr.destroy();
  }
});

test("APPS-9: unawaited approvals settle cleanly and unknown approvals can be reconciled by an operator", async (t) => {
  const directory = await realpath(await createTestDirectory(t, "maybeclaw/apps9"));
  const password = randomBytes(24).toString("base64url");
  const agent = { id: "code", adapter: "may" };
  const configuration = {
    defaultModel: "stub",
    providers: { local: { adapter: "openai-responses", apiKey: "unused-key" } },
    models: { stub: { provider: "local", model: "gpt-4o-mini" } },
    apps: {
      maybeclaw: {
        version: 2,
        server: { auth: { password } },
        agents: [agent],
      },
    },
  };
  const configPath = join(directory, "config.json");
  await writeFile(configPath, JSON.stringify(configuration));
  const gateway = new AgentGateway({ directory, configPath, settings: gatewaySettings(configuration) });
  let server;
  try {
    server = await startGatewayServer({ gateway, port: 0 });
    const session = gateway.createSession(operator, "approval-reconcile", ["code"]);

    // Part 1: tool approval when agent has no binding / is no longer waiting becomes cancelled (not unknown).
    const unawaitedId = "approval-unawaited";
    gateway.store.put("approvals", unawaitedId, {
      id: unawaitedId,
      sessionId: session.id,
      agentId: "code",
      requestId: "req-1",
      kind: "tool",
      status: "pending",
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      text: "tool wait",
      actor: operator,
    });
    await assert.rejects(gateway.resolveApproval(unawaitedId, operator, "allow"), /已不再等待/u);
    assert.equal(gateway.store.get("approvals", unawaitedId).status, "cancelled");

    // Part 2: unknown approval blocks updateAgent until operator reconciles it via HTTP /api/v2/approvals/:id/reconcile.
    const unknownId = "approval-unknown";
    gateway.store.put("approvals", unknownId, {
      id: unknownId,
      sessionId: session.id,
      agentId: "code",
      requestId: "req-2",
      kind: "tool",
      status: "unknown",
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      text: "crash during resolve",
      actor: operator,
    });
    await assert.rejects(gateway.updateAgent("code", operator, { ...agent, name: "renamed" }), /需要核对的审批结果/u);

    const nonOperator = { kind: "platform", account: "telegram:1", userId: "u1", conversation: "c1" };
    assert.throws(() => gateway.reconcileApproval(unknownId, nonOperator, "cancelled"), /管理员|operator/iu);

    const login = await fetch(`${server.url}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const { token } = await login.json();
    const reconciled = await fetch(`${server.url}/api/v2/approvals/${unknownId}/reconcile`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ status: "cancelled" }),
    });
    assert.equal(reconciled.status, 200);
    assert.equal((await reconciled.json()).approval.status, "cancelled");

    await gateway.updateAgent("code", operator, { ...agent, name: "renamed" });
    assert.equal(gateway.configuration(operator).agents[0].name, "renamed");
  } finally {
    if (server) await server.close();
    await gateway.close();
  }
});

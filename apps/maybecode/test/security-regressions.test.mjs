import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, lstat, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import { createGlobTool, createGrepTool, createReadTool, createWriteTool } from "@sortedyuan/coding-tools";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { InMemorySessionCatalog } from "@sortedyuan/may/session/catalog";
import { openConfiguredMaybeCode, runMaybeCode } from "../dist/index.js";
import { MaybeCodeWorkspace } from "../dist/workspace.js";
import { MaybeCodeTerminalWeb } from "../dist/terminal-web.js";
import { createCodingPermissionPolicy } from "../dist/policy.js";
import { readMaybeCodeSettings } from "../dist/settings.js";
import { parseTeamPlan } from "../dist/team-plan.js";
import { captureMaybeCodeControlToken, runMaybeCodeWebUI } from "../dist/web-ui.js";
import { assistantMessage } from "./fixtures/application.mjs";

const execute = promisify(execFile);

function toolContext() {
  return {
    runId: "run_test",
    step: 1,
    toolCallId: "call_test",
    idempotencyKey: "run_test:1:call_test",
    signal: new AbortController().signal,
    report() {},
  };
}

function mockMcpPool(onClose) {
  let releaseEvents = () => {};
  const closedEvent = new Promise((resolve) => {
    releaseEvents = resolve;
  });
  return {
    async refresh() {},
    async reconnect() {},
    events: {
      async *[Symbol.asyncIterator]() {
        await closedEvent;
      },
    },
    tools: [],
    status() {
      return [];
    },
    async close() {
      onClose();
      releaseEvents();
    },
  };
}

test("XAPP-1: web UI startup scrubs MAYBECODE_CONTROL_TOKEN from process.env before spawning children", async (t) => {
  const previous = process.env.MAYBECODE_CONTROL_TOKEN;
  const token = "control-token-scrub-regression-0123456789";
  t.after(() => {
    if (previous === undefined) delete process.env.MAYBECODE_CONTROL_TOKEN;
    else process.env.MAYBECODE_CONTROL_TOKEN = previous;
  });

  process.env.MAYBECODE_CONTROL_TOKEN = token;
  const captured = captureMaybeCodeControlToken();
  assert.equal(captured, token);
  assert.equal(process.env.MAYBECODE_CONTROL_TOKEN, undefined);

  const workspace = await realpath(await createTestDirectory(t, "maybecode/xapp1"));
  let envDuringOpen = "unset";
  process.env.MAYBECODE_CONTROL_TOKEN = token;
  const code = await runMaybeCode(["--ui", "web", "--port", "0", workspace], {
    terminal: { write() {}, close() {} },
    open: async () => {
      envDuringOpen = process.env.MAYBECODE_CONTROL_TOKEN;
      throw new Error("stop-after-open");
    },
  });
  assert.equal(code, 1);
  assert.equal(envDuringOpen, undefined, "runMaybeCode must delete MAYBECODE_CONTROL_TOKEN before open()");
  assert.equal(process.env.MAYBECODE_CONTROL_TOKEN, undefined);

  // Direct runMaybeCodeWebUI invocation also deletes MAYBECODE_CONTROL_TOKEN immediately on read.
  process.env.MAYBECODE_CONTROL_TOKEN = token;
  const app = await MaybeCodeWorkspace.open({
    git: false,
    workspace,
    model: {
      async *stream() {
        yield { type: "response.completed", message: assistantMessage("ok") };
      },
    },
    store: new InMemorySessionStore(),
    catalog: new InMemorySessionCatalog(),
    autoResume: false,
    requestRecording: "off",
  });
  await assert.rejects(runMaybeCodeWebUI(app, { port: -1, write() {} }));
  assert.equal(process.env.MAYBECODE_CONTROL_TOKEN, undefined);
});

test("APPS-2: parseTeamPlan rejects lsp_rename in read-only mode and allows it in coding mode", () => {
  const basePlan = {
    format: 1,
    roles: {
      reviewer: { tools: ["read", "lsp_rename"] },
    },
    tasks: [{ id: "inspect", agent: "reviewer", input: "Inspect symbols" }],
    resultTaskId: "inspect",
  };
  assert.throws(() => parseTeamPlan(basePlan, { mode: "read-only" }), /lsp_rename.*--mode coding/u);
  const codingPlan = parseTeamPlan(basePlan, { mode: "coding" });
  assert.deepEqual(codingPlan.roles.reviewer.tools, ["read", "lsp_rename"]);
});

test("APPS-3: coding permission policy blocks case-variant rules paths and grep/glob reads of rules", async (t) => {
  const root = await realpath(await createTestDirectory(t, "maybecode/apps3"));
  await mkdir(join(root, ".may", "skills"), { recursive: true });
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src", "index.ts"), "export const ok = true;\n");

  const policy = createCodingPermissionPolicy({
    mode: () => "yolo",
    persistent: { workspace: root, scopeId: "project:test:main" },
  });
  const write = createWriteTool({ cwd: root });
  const read = createReadTool({ cwd: root });
  const grep = createGrepTool({ cwd: root });
  const glob = createGlobTool({ cwd: root });

  for (const path of [
    ".may/Permission-Rules.json",
    ".MAY/permission-rules.json",
    ".may/Permission-Rules.json.lock",
    ".MAY/PERMISSION-RULES.JSON.tmp",
  ]) {
    assert.equal(
      await policy({ tool: write, input: { path, content: "{}" }, context: toolContext() }),
      "deny",
      `write should deny ${path}`,
    );
    assert.equal(
      await policy({ tool: read, input: { path }, context: toolContext() }),
      "deny",
      `read should deny ${path}`,
    );
  }

  for (const input of [
    { pattern: "allow", path: ".may" },
    { pattern: "allow", path: ".MAY" },
    { pattern: "allow", path: ".may/permission-rules.json" },
    { pattern: "allow", path: ".MAY/Permission-Rules.json" },
    { pattern: "allow", glob: ".may/**" },
    { pattern: "allow", glob: "**/permission-rules*" },
  ]) {
    assert.equal(
      await policy({ tool: grep, input, context: toolContext() }),
      "deny",
      `grep should deny ${JSON.stringify(input)}`,
    );
  }

  // Normal workspace grep and .may/skills grep remain allowed.
  assert.equal(await policy({ tool: grep, input: { pattern: "permission-rules" }, context: toolContext() }), "allow");
  assert.equal(
    await policy({ tool: grep, input: { pattern: "skill", path: ".may/skills" }, context: toolContext() }),
    "allow",
  );

  // Glob targeting .may, basename-only hidden sweeps, repeated ./ prefixes, or wildcards is denied.
  assert.equal(await policy({ tool: glob, input: { pattern: "*", path: ".may" }, context: toolContext() }), "deny");
  assert.equal(
    await policy({ tool: glob, input: { pattern: "**/*", includeHidden: true }, context: toolContext() }),
    "deny",
  );
  assert.equal(
    await policy({
      tool: glob,
      input: { pattern: "permission-rules.json", includeHidden: true },
      context: toolContext(),
    }),
    "deny",
  );
  assert.equal(
    await policy({ tool: glob, input: { pattern: "././.may/**", includeHidden: true }, context: toolContext() }),
    "deny",
  );
  assert.equal(
    await policy({ tool: glob, input: { pattern: ".github/**", includeHidden: true }, context: toolContext() }),
    "allow",
  );
  assert.equal(await policy({ tool: glob, input: { pattern: "**/*.ts" }, context: toolContext() }), "allow");
});

test("APPS-7: MaybeCodeTerminalWeb opens a 0o600 redirect file instead of passing ticket in argv", async (t) => {
  const workspace = await realpath(await createTestDirectory(t, "maybecode/apps7"));
  const app = await MaybeCodeWorkspace.open({
    git: false,
    workspace,
    model: {
      async *stream() {
        yield { type: "response.completed", message: assistantMessage("ok") };
      },
    },
    store: new InMemorySessionStore(),
    catalog: new InMemorySessionCatalog(),
    autoResume: false,
    requestRecording: "off",
  });
  let openedTarget = "";
  const terminal = new MaybeCodeTerminalWeb(app, undefined, async (target) => {
    openedTarget = target;
  });
  try {
    const url = await terminal.open();
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
    assert.ok(!openedTarget.includes("#may-connect="), "open target must not include login ticket in argv");
    assert.ok(openedTarget.endsWith("login.html"));
    const html = await readFile(openedTarget, "utf8");
    assert.match(html, /#may-connect=/u);
    if (process.platform !== "win32") {
      const mode = (await stat(openedTarget)).mode & 0o777;
      assert.equal(mode, 0o600);
    }
  } finally {
    await terminal.close();
  }
  await assert.rejects(access(openedTarget));
});

test("APPS-8: deleting a worktree closes its cached MCP host and permission store before git removal", async (t) => {
  const root = await realpath(await createTestDirectory(t, "maybecode/apps8"));
  const workspace = join(root, "project");
  await mkdir(workspace);
  const runGit = async (...args) => (await execute("git", args, { cwd: workspace })).stdout.trim();
  await runGit("init", "-b", "main");
  await runGit("config", "--local", "user.name", "May Test");
  await runGit("config", "--local", "user.email", "may-test@example.invalid");
  await writeFile(join(workspace, "file.txt"), "initial\n");

  const openedPools = [];
  let turn = 0;
  const app = await openConfiguredMaybeCode(
    {
      workspace,
      dataDirectory: join(root, "data"),
      skills: false,
      goals: false,
      subagents: false,
      observability: false,
      plugins: [],
      permissionMode: "yolo",
      persistentRules: true,
      mcp: { servers: [{ id: "stub", command: process.execPath, args: ["-e", ""], required: false }] },
      git: {
        dataRoot: join(root, "git-records"),
        worktreesRoot: join(root, "worktrees"),
        authorizeCommit: () => true,
      },
    },
    {
      async loadConfig() {
        return {
          path: join(root, "config.json"),
          providers: { local: { adapter: "test", apiKey: "test" } },
          models: { chat: { provider: "local", model: "test" } },
          defaultModel: "chat",
          apps: { maybecode: { requestRecording: "off", retry: false } },
        };
      },
      createModel() {
        return {
          async *stream(request) {
            const last = request.messages.at(-1);
            if (last?.role === "tool") {
              yield { type: "response.completed", message: assistantMessage("written") };
              return;
            }
            turn += 1;
            yield {
              type: "response.completed",
              message: {
                role: "assistant",
                content: [{ type: "text", text: "writing" }],
                toolCalls: [{ id: `w-${turn}`, name: "write", input: { path: "file.txt", content: `v${turn}\n` } }],
              },
            };
          },
        };
      },
      async openMcp(options) {
        const record = { cwd: options.servers[0]?.cwd, closed: false };
        openedPools.push(record);
        return mockMcpPool(() => {
          record.closed = true;
        });
      },
    },
  );
  try {
    const first = await app.submit({ input: "edit once" });
    await first.result;
    const point = (await app.getForkPoints()).find((item) => item.runId === first.id);
    assert.ok(point?.worktreeAvailable);

    const originalSessionId = app.sessionId;
    const worktreeSessionId = await app.forkSession(point.id, "worktree");
    const worktreePath = app.workspace;
    assert.notEqual(worktreePath, workspace);
    assert.equal(openedPools.length, 2);
    assert.equal(openedPools[1].closed, false);

    await app.resumeSession(originalSessionId);
    await app.deleteSession(worktreeSessionId);
    const [tree] = await app.getWorktrees();
    // First deleteWorktree releases cached MCP host and permission store before git checks cleanliness.
    await assert.rejects(app.deleteWorktree(tree.id), /Worktree has file changes or ignored files to preserve/u);
    assert.equal(openedPools[1].closed, true, "worktree MCP pool must be closed on deleteWorktree");
    assert.equal(openedPools[0].closed, false, "root workspace MCP pool must remain open");
    // Removing .may succeeds (confirming FilePermissionRuleStore lock was released), then worktree deletes cleanly.
    await rm(join(worktreePath, ".may"), { recursive: true, force: true });
    await app.deleteWorktree(tree.id);
    await assert.rejects(lstat(worktreePath));
  } finally {
    await app.close();
  }
});

test("APPS-12: fetch.allowedOrigins rejects non-HTTP schemes and MCP sampling enforces webSearch: false", async (t) => {
  const root = await realpath(await createTestDirectory(t, "maybecode/apps12"));
  for (const origin of ["ws://example.com", "wss://example.com", "ftp://example.com"]) {
    assert.throws(
      () =>
        readMaybeCodeSettings({
          path: join(root, "config.json"),
          providers: {},
          models: {},
          apps: { maybecode: { fetch: { allowedOrigins: [origin] } } },
        }),
      /canonical HTTP or HTTPS origin|must match pattern/u,
    );
  }
  assert.throws(
    () =>
      readMaybeCodeSettings({
        path: join(root, "config.json"),
        providers: {},
        models: {},
        apps: { maybecode: { fetch: { allowedOrigins: ["https://example.com:443"] } } },
      }),
    /canonical HTTP or HTTPS origin/u,
  );
  const valid = readMaybeCodeSettings({
    path: join(root, "config.json"),
    providers: {},
    models: {},
    apps: { maybecode: { fetch: { allowedOrigins: ["http://localhost:8080", "https://example.com"] } } },
  });
  assert.deepEqual(valid.fetch.allowedOrigins, ["http://localhost:8080", "https://example.com"]);

  const selections = [];
  let openedMcp;
  const app = await openConfiguredMaybeCode(
    {
      git: false,
      workspace: root,
      dataDirectory: join(root, "data"),
      autoResume: false,
      skills: false,
      goals: false,
      subagents: false,
      observability: false,
    },
    {
      async loadConfig() {
        return {
          path: join(root, "config.json"),
          providers: { local: { adapter: "openai-responses", apiKey: "test" } },
          models: {
            chat: { provider: "local", model: "gpt-4o", options: { webSearch: true } },
          },
          defaultModel: "chat",
          apps: {
            maybecode: {
              requestRecording: "off",
              retry: false,
              webSearch: false,
              mcpServers: { local: { command: "stub" } },
            },
          },
        };
      },
      createModel(selection) {
        selections.push(selection);
        return {
          limits: { maxOutputTokens: selection.options.maxOutputTokens ?? 256 },
          async *stream() {
            yield { type: "response.completed", message: assistantMessage("sampled") };
          },
        };
      },
      async openMcp(options) {
        openedMcp = options;
        return mockMcpPool(() => {});
      },
    },
  );
  try {
    await openedMcp.hostServices.sampling.createMessage(
      {
        maxTokens: 64,
        messages: [{ role: "user", content: { type: "text", text: "hello" } }],
      },
      {
        serverId: "local",
        signal: new AbortController().signal,
        owner: { workspaceId: app.workspace, sessionId: app.sessionId },
      },
    );
    assert.equal(selections.length, 2);
    assert.equal(selections[1].options.webSearch, false);
  } finally {
    await app.close();
  }
});

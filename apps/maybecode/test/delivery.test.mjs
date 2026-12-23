import assert from "node:assert/strict";
import test from "node:test";
import { writeFile, readFile, unlink, link, open, stat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { RunBudgetMeter } from "@sortedyuan/may/core";
import { createDeliveryTool } from "@sortedyuan/coding-tools";
import { SharedWorkspaceFileGuard } from "@sortedyuan/coordination/delegation";
import { createTestDirectory } from "@sortedyuan/test-support";
import { MaybeCodeApplication } from "../dist/application.js";
import { parseMaybeCodeArgs } from "../dist/args.js";
import { withRunProgress } from "../dist/delivery-budget.js";
import { GitRequestController } from "../dist/git-request.js";
import { readMaybeCodeSettings } from "../dist/settings.js";

test("ACP supports the main step ceiling and the config validator rejects invalid limits", () => {
  assert.equal(parseMaybeCodeArgs(["acp", "--max-steps", "96"]).maxSteps, 96);
  for (const value of ["0", "-1", "2.5", "9007199254740992"])
    assert.throws(() => parseMaybeCodeArgs(["acp", "--max-steps", value]));
  const settings = (maybecode) => readMaybeCodeSettings({ path: "test", apps: { maybecode } });
  assert.equal(settings({ maxSteps: 128, budgetAwareness: true, delivery: false }).maxSteps, 128);
  const options = {
    maxSteps: null,
    subagents: {
      maxModelCalls: null,
      maxCostUsd: 2,
      reservationCostUsd: 0.1,
      reserveMainCostUsd: 0.25,
      tokenPrices: { inputUsdPerMillion: 1, outputUsdPerMillion: 4 },
      limits: { maxDurationMs: 28_800_000 },
      scheduling: { admission: "adaptive", waitPolicy: "batch", batchWindowMs: 5000, strategy: "auto" },
      defaultBudget: { softModelCalls: 24, finalizeMultiplier: 1.5, warningThresholds: [0.5, 0.25, 0.1] },
      roles: { worker: { budget: { softModelCalls: 12 } } },
    },
  };
  assert.deepEqual(settings(options), options);
  assert.throws(() => settings({ subagents: { scheduling: { waitPolicy: "unknown" } } }));
  assert.throws(() => settings({ subagents: { tokenPrices: { inputUsdPerMillion: "1" } } }));
  assert.throws(() => settings({ maxSteps: 0 }));
  assert.throws(() => settings({ delivery: "yes" }));
});

test("model gets the effective remaining limits and a last chance to deliver, without polluting Session", async (t) => {
  const requests = [];
  const model = {
    async *stream(request) {
      requests.push(request);
      const message =
        requests.length === 1
          ? { role: "assistant", content: [], toolCalls: [{ id: "task", name: "probe", input: {} }] }
          : { role: "assistant", content: [{ type: "text", text: "complete" }] };
      yield { type: "response.completed", message, usage: { inputTokens: 32, outputTokens: 8, totalTokens: 40 } };
    },
  };
  const store = new InMemorySessionStore();
  const app = await MaybeCodeApplication.open({
    workspace: await createTestDirectory(t, "deliver-run"),
    session: { store },
    runtime: {
      model,
      maxSteps: 96,
      runBudget: { maxSteps: 2, maxToolCalls: 3, maxTotalTokens: 500, maxDurationMs: 60000, maxModelCalls: 4 },
      tools: [
        {
          name: "probe",
          description: "probe",
          inputSchema: { type: "object" },
          async execute() {
            return "ok";
          },
        },
      ],
    },
    plugins: { skills: false, subagents: false },
    permissions: { permissionPolicy: () => "allow" },
    tracing: { requestRecording: "off" },
  });
  t.after(() => app.close());
  await (
    await app.submit({ input: "act" })
  ).result;
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].tools, []);
  const text = requests[1].messages.at(-1).content.at(-1).text;
  for (const part of [
    "Delivery window",
    "steps=0",
    "modelCalls=2",
    "toolCalls=2",
    "totalTokens=460",
    "durationMs=",
    "last model request",
  ])
    assert.ok(text.includes(part), text);
  assert.equal(requests[1].messages.filter((m) => m.hostInstructionDelta).length, 0);
  assert.equal(requests[1].messages.at(-1).role, "tool");
  assert.doesNotMatch(JSON.stringify(await app.history()), /Host Run budget/);
});

test("repeated large tool results are shortened only in model input and server pauses are preserved", () => {
  const meter = new RunBudgetMeter({});
  meter.startModel(2);
  const tool = { role: "tool", name: "shell", toolCallId: "a", content: [{ type: "text", text: "x".repeat(4096) }] };
  const request = { messages: [tool, { ...tool, toolCallId: "b" }], tools: [] };
  const updated = withRunProgress(request, meter.progress(32));
  assert.match(updated.messages[1].content[0].text, /Identical result to tool call "a"/);
  assert.equal(request.messages[1].content[0].text.length, 4096);
  assert.equal(updated.messages[0], tool);
  const paused = {
    ...request,
    messages: [...request.messages, { role: "assistant", continuation: "server-tool-pause", content: [] }],
  };
  assert.equal(withRunProgress(paused, meter.progress(32)), paused);
});

test("the delivery window retains local tools and worker controls until no tool calls remain", () => {
  const meter = new RunBudgetMeter({ maxToolCalls: 5 });
  const tools = ["delegate_tasks", "write", "check_delegated_task", "cancel_delegated_task"].map((name) => ({ name }));
  const request = { messages: [], tools };
  meter.startModel(1);
  assert.deepEqual(withRunProgress(request, meter.progress(8)).tools, tools);
  meter.startModel(6);
  assert.deepEqual(withRunProgress(request, meter.progress(8)).tools, tools.slice(1));
  meter.reserveTools(5);
  assert.deepEqual(withRunProgress(request, meter.progress(8)).tools, []);
  assert.equal(request.tools.length, 4);
});

test("a one-step main Run delivers immediately and uncapped Runs display no artificial limit", () => {
  const meter = new RunBudgetMeter({});
  meter.startModel(1);
  const request = { messages: [], tools: [{ name: "write" }, { name: "continue_delegated_task" }] };
  const final = withRunProgress(request, meter.progress(1));
  assert.deepEqual(final.tools, []);
  assert.match(JSON.stringify(final.messages), /last model request/);
  assert.equal(withRunProgress(request, meter.progress(null)), request);
});

test("stale model tool calls cannot launch workers or jobs during final delivery", async (t) => {
  const executed = [];
  const attempts = ["probe", "delegate_tasks", "shell_job"];
  let step = 0;
  const model = {
    async *stream(request) {
      const name = attempts[step++];
      if (step === 2) assert.ok(!request.tools.some((tool) => tool.name === "delegate_tasks"));
      const message = name
        ? { role: "assistant", content: [], toolCalls: [{ id: "tool-" + step, name, input: { action: "start" } }] }
        : { role: "assistant", content: [{ type: "text", text: "done" }] };
      yield { type: "response.completed", message };
    },
  };
  const app = await MaybeCodeApplication.open({
    workspace: await createTestDirectory(t, "delivery-window"),
    session: { store: new InMemorySessionStore() },
    runtime: {
      model,
      maxSteps: 4,
      tools: attempts.map((name) => ({
        name,
        description: name,
        inputSchema: { type: "object" },
        async execute() {
          executed.push(name);
          return "ok";
        },
      })),
    },
    plugins: { skills: false, subagents: false },
    permissions: { permissionPolicy: () => "allow" },
    tracing: { requestRecording: "off" },
  });
  t.after(() => app.close());
  await (
    await app.submit({ input: "act" })
  ).result;
  assert.deepEqual(executed, ["probe"]);
});

function deliveryTool(workspace) {
  return new SharedWorkspaceFileGuard(workspace, {
    toolFactories: { delivery: (guard) => createDeliveryTool({ cwd: workspace, guard }) },
  }).create({ names: ["delivery"], requireRead: false }).tools[0];
}

test("only a delivery restore prepares a Git checkpoint", async (t) => {
  const tool = deliveryTool(await createTestDirectory(t, "delivery-git"));
  let rounds = 0;
  const git = new GitRequestController({
    autoCommit: true,
    async beginRound() {
      rounds++;
      return { async close() {} };
    },
  });
  git.begin("session");
  t.after(() => git.close());
  const run = (action) =>
    git.beforeToolExecute({ tool, input: { action }, context: { signal: new AbortController().signal } });
  for (const action of ["list", "save", "verify"]) await run(action);
  assert.equal(rounds, 0);
  await run("restore");
  assert.equal(rounds, 1);
});

test("MaybeCode keeps a snapshot available through later edits and restores the checked file", async (t) => {
  const workspace = await createTestDirectory(t, "delivery-plugin");
  const path = "output.txt";
  const paths = [path];
  const model = {
    async *stream(request) {
      const results = request.messages.filter((message) => message.role === "tool");
      const reply = (name, input) => ({
        type: "response.completed",
        message: { role: "assistant", content: [], toolCalls: [{ id: "c" + results.length, name, input }] },
      });
      const last = results.at(-1);
      assert.ok(!last?.isError, JSON.stringify(last));
      switch (results.length) {
        case 0:
          assert.ok(request.tools.some((tool) => tool.name === "delivery"));
          yield reply("write", { path, content: "checked" });
          return;
        case 1:
          yield reply("delivery", { action: "save", paths });
          return;
        case 2:
          yield reply("write", { path, content: "experiment" });
          return;
        case 3:
          yield reply("delivery", { action: "verify", paths, id: results[1].content[0].value.id });
          return;
        case 4:
          assert.equal(last.content[0].value.matches, false);
          yield reply("delivery", {
            action: "restore",
            paths,
            id: results[1].content[0].value.id,
            current: last.content[0].value.current,
          });
          return;
        default:
          assert.equal(last.content[0].value.restored, results[1].content[0].value.id);
          yield {
            type: "response.completed",
            message: { role: "assistant", content: [{ type: "text", text: "done" }] },
          };
      }
    },
  };
  const app = await MaybeCodeApplication.open({
    workspace,
    session: { store: new InMemorySessionStore() },
    runtime: { model },
    plugins: { skills: false, subagents: false },
    permissions: { permissionModeSource: () => "yolo" },
    tracing: { requestRecording: "off" },
  });
  t.after(() => app.close());
  await (
    await app.submit({ input: "keep the checked result" })
  ).result;
  assert.equal(await readFile(join(workspace, path), "utf8"), "checked");
});

test("guarded delivery snapshots reject stale restores, altered paths, protected files and unsafe links", async (t) => {
  const workspace = await createTestDirectory(t, "delivery-files");
  const create = () => deliveryTool(workspace);
  const tool = create();
  const invoke = (input, selected = tool) => selected.execute(input, { signal: new AbortController().signal });
  const paths = ["rules.txt", "ordering.txt"];
  const [a, b] = paths.map((path) => join(workspace, path));
  await writeFile(a, "best");
  await writeFile(b, "order");
  const { id } = await invoke({ action: "save", paths, note: "checked" });
  assert.equal((await invoke({ action: "list" })).snapshots[0].note, "checked");
  assert.equal((await invoke({ action: "verify", paths, id })).matches, true);
  await writeFile(a, "experiment");
  await unlink(b);
  const { current, changed } = await invoke({ action: "verify", paths, id });
  assert.deepEqual(changed, paths);
  await writeFile(a, "newer");
  await assert.rejects(invoke({ action: "restore", paths, id, current }), /changed|conflict/i);
  assert.equal(await readFile(a, "utf8"), "newer");
  const fresh = await invoke({ action: "verify", paths, id });
  await invoke({ action: "restore", paths, id, current: fresh.current });
  assert.equal(await readFile(a, "utf8"), "best");
  assert.equal(await readFile(b, "utf8"), "order");
  if (process.platform !== "win32") assert.equal((await stat(b)).mode & 0o077, 0);
  await assert.rejects(invoke({ action: "verify", paths: [paths[0]], id }), /mismatch/u);
  await assert.rejects(invoke({ action: "verify", paths, id }, create()), /Unknown/u);
  for (const path of ["../outside", ".git/info", "../unsafe", "./.may/permission-rules.json"])
    await assert.rejects(invoke({ action: "save", paths: [path] }));
  await link(a, join(workspace, "alias"));
  await assert.rejects(invoke({ action: "save", paths }), /Unsafe/u);
});

test("restore detects edits during staging and rolls back only its own changes", async (t) => {
  const workspace = await createTestDirectory(t, "delivery-rollback");
  const tool = deliveryTool(workspace);
  const paths = ["a", "b"];
  const invoke = (action, options = {}) =>
    tool.execute({ action, paths, ...options }, { signal: new AbortController().signal });
  for (const path of paths) await writeFile(join(workspace, path), "saved");
  const { id } = await invoke("save");
  for (const path of paths) await writeFile(join(workspace, path), "prior");
  const { current } = await invoke("verify", { id });
  const handle = await open(join(workspace, "a"), "r");
  const prototype = Object.getPrototypeOf(handle);
  await handle.close();
  const sync = prototype.sync;
  t.mock.method(prototype, "sync", async function () {
    await sync.call(this);
    if ((await readdir(workspace)).some((name) => name.startsWith(".b.") && name.endsWith(".pending"))) {
      await writeFile(join(workspace, "b"), "external change");
    }
  });
  await assert.rejects(invoke("restore", { id, current }), /Concurrent modification of b/);
  assert.equal(await readFile(join(workspace, "a"), "utf8"), "prior");
  assert.equal(await readFile(join(workspace, "b"), "utf8"), "external change");
});

test(
  "directory sync failure after replacement also rolls back the last file",
  { skip: process.platform === "win32" },
  async (t) => {
    const workspace = await createTestDirectory(t, "delivery-fsync");
    const tool = deliveryTool(workspace);
    const path = join(workspace, "file");
    const invoke = (action, options = {}) =>
      tool.execute({ action, paths: ["file"], ...options }, { signal: new AbortController().signal });
    await writeFile(path, "saved");
    const { id } = await invoke("save");
    await writeFile(path, "prior");
    const { current } = await invoke("verify", { id });
    const handle = await open(path, "r");
    const prototype = Object.getPrototypeOf(handle);
    await handle.close();
    const sync = prototype.sync;
    let injected = false;
    t.mock.method(prototype, "sync", async function () {
      if (!injected && (await this.stat()).isDirectory()) {
        injected = true;
        throw new Error("directory sync failure");
      }
      await sync.call(this);
    });
    await assert.rejects(invoke("restore", { id, current }), /directory synchronization failed/);
    assert.equal(await readFile(path, "utf8"), "prior");
  },
);

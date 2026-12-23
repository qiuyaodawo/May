import assert from "node:assert/strict";
import test from "node:test";
import { defineAgent } from "@sortedyuan/may";
import { MayError } from "@sortedyuan/may/core";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { DelegationAdmission } from "../dist/delegation/subagent-admission.js";
import { resolveSubagentConfiguration } from "../dist/delegation/index.js";
import {
  CoordinationRuntime,
  InMemoryCoordinationStore,
  createApplicationAgent,
  validateCoordinationSnapshot,
} from "../dist/index.js";

const root = { id: "root", agent: "lead", input: "start" };
const child = { id: "work", agent: "worker", input: "do work", files: ["result.txt"] };
const policy = { version: "v1", authorize: () => true, authorizeDelegation: () => true };

test("mixed new and resumed work checks the same file scopes and wait policy in both command orders", async (t) => {
  for (const mode of ["overlap", "batch", "all"]) {
    for (const resumeFirst of [false, true]) {
      const config = resolveSubagentConfiguration({
        scheduling: { strategy: "auto", admission: "adaptive", waitPolicy: "batch", batchWindowMs: 5000 },
        limits: { maxConcurrent: 3 },
      });
      const newer = {
        ...child,
        id: "newer",
        input: "new task",
        files: [mode === "overlap" ? "./result.txt" : "other.txt"],
      };
      let runtime;
      const admission = new DelegationAdmission(
        {
          totals: async () => ({ modelCalls: 10, totalTokens: 10, costUsd: 0, blocked: false }),
        },
        config,
        { remainingMs: 500000 },
        () => runtime.snapshot().tasks,
      );
      const stage = { text: "stage", runId: "one", partial: true };
      const launched = [];
      const lead = {
        version: "v1",
        recover: async () => ({ status: "not-started" }),
        async execute({ task }, context) {
          const commands = admission.bind(context, task.id);
          if (task.turn === 0) {
            await commands.delegate("start", [child]);
            return { yielded: true };
          }
          if (task.turn === 1) {
            const resume = () => commands.continueDelegatedTask("resume", child.id, "verify");
            const create = () =>
              commands.delegate(
                "new",
                [newer],
                mode === "all" ? { waitPolicy: "all" } : { waitPolicy: "batch", batchWindowMs: 5000 },
              );
            if (resumeFirst) await resume();
            const receipt = await create();
            if (mode === "overlap" && resumeFirst) {
              assert.deepEqual(receipt.taskIds, []);
              assert.match(receipt.rejected[0].reason, /Overlapping write scope/u);
            } else assert.deepEqual(receipt.taskIds, [newer.id]);
            if (!resumeFirst) {
              if (mode === "overlap") await assert.rejects(resume(), { code: "DELEGATION_CONFLICT" });
              else await resume();
            }
            const parent = runtime.snapshot().tasks[0];
            if (mode !== "overlap") {
              assert.equal(parent.waitPolicy ?? "all", mode);
              assert.equal(parent.batchWindowMs, mode === "batch" ? 5000 : undefined);
              await assert.rejects(
                commands.delegate("mixed", [{ ...newer, id: "third", input: "last", files: [] }], {
                  waitPolicy: "any",
                }),
                /same policy/u,
              );
            }
            return { yielded: true };
          }
          return { text: "finished" };
        },
      };
      const worker = {
        version: "v1",
        recover: async () => ({ status: "completed", output: stage }),
        async execute({ task }) {
          launched.push(task.id);
          return task.id === child.id && !task.turn ? stage : { text: "ok" };
        },
      };
      runtime = await CoordinationRuntime.create({
        id: "mix",
        store: new InMemoryCoordinationStore(),
        agents: { lead, worker },
        policy: { ...policy, authorizeContinuation: () => true },
        tasks: [{ ...root, id: "request" }],
        limits: { maxConcurrent: 3 },
      });
      t.after(() => runtime.close());
      const state = await runtime.wait();
      assert.equal(state.tasks[0].output?.text, "finished", JSON.stringify(state.tasks[0]));
      assert.deepEqual(
        launched,
        mode === "overlap" ? ["work", resumeFirst ? "work" : "newer"] : ["work", "work", "newer"],
      );
    }
  }
});
const call = (id, name, input) => ({
  type: "response.completed",
  message: { role: "assistant", content: [], toolCalls: [{ id, name, input }] },
});
const response = (text) => ({
  type: "response.completed",
  message: { role: "assistant", content: [{ type: "text", text }] },
});

function application(store, stream, options = {}, extra = []) {
  return createApplicationAgent({
    version: "v1",
    store,
    ...options,
    definition: ({ tools }) =>
      defineAgent({
        model: { stream },
        tools: [...tools, ...extra],
        requestRecording: "off",
        permissionPolicy: () => "allow",
      }),
  });
}

test("a verified stage reuses the Task, files, dispatch and Session and never repeats a completed effect", async (t) => {
  const sessions = new InMemorySessionStore();
  const store = new InMemoryCoordinationStore();
  const approvals = [];
  const requests = [];
  const childRequests = [];
  let writes = 0;
  const lead = application(
    sessions,
    async function* (request) {
      requests.push(request);
      if (requests.length === 1) yield call("delegate", "delegate_tasks", { tasks: [child] });
      else if (requests.length === 2)
        yield call("continue", "continue_delegated_task", { taskId: "work", input: "verify the artifact" });
      else yield response("ready");
    },
    { delegation: true, delegationOptions: { waitPolicy: "any" } },
  );
  const worker = application(
    sessions,
    async function* (request) {
      childRequests.push(request);
      if (childRequests.length === 1) yield call("write", "effect", {});
      else if (childRequests.length === 2) yield call("stage", "submit_result", { summary: "wrote file" });
      else yield call("finished", "submit_result", { partial: false, summary: "verified" });
    },
    { partialResults: true },
    [
      {
        name: "effect",
        description: "Record an effect",
        inputSchema: { type: "object", properties: {} },
        async execute() {
          writes += 1;
          return { ok: true };
        },
      },
    ],
  );
  const config = {
    id: "stage",
    store,
    agents: { lead, worker },
    policy: {
      ...policy,
      authorizeContinuation(parent, task, input) {
        approvals.push([parent.id, task.id, task.output?.partial, input]);
        return task.output?.partial === true;
      },
    },
  };
  const runtime = await CoordinationRuntime.create({
    ...config,
    tasks: [root],
    limits: { maxConcurrent: 1, maxTasks: 2 },
  });
  t.after(() => runtime.close());
  const state = await runtime.wait();
  const [parent, task] = state.tasks;
  assert.equal(parent.status, "completed", JSON.stringify(parent));
  assert.equal(task.output?.text, "verified", JSON.stringify(task));
  assert.equal(task.output.partial, undefined);
  assert.equal(writes, 1);
  assert.equal(task.turn, 1);
  assert.deepEqual(task.files, ["result.txt"]);
  assert.deepEqual(approvals, Array(2).fill(["root", "work", true, "verify the artifact"]));
  const history = await sessions.read(task.sessionId);
  assert.deepEqual(
    history.filter((event) => event.type === "input.submitted").map((event) => event.inputId),
    [task.dispatchId + ":0", task.dispatchId + ":1"],
  );
  const yielded = history.filter((event) => event.type === "run.yielded");
  assert.equal(yielded.length, 2);
  assert.equal(task.continuations[0].output.runId, yielded[0].runId);
  assert.equal(task.continuations[0].output.text, "wrote file");
  assert.equal(task.continuations[0].output.partial, true);
  const lastData = (request) =>
    request.messages
      .filter((message) => message.role === "user")
      .at(-1)
      .content.find((part) => part.type === "json").value;
  assert.deepEqual(lastData(requests[1]), [{ taskId: "work", status: "completed", text: "wrote file", partial: true }]);
  assert.deepEqual(lastData(childRequests[2]), { nextStage: "verify the artifact" });
  assert.deepEqual(lastData(requests[2]), [{ taskId: "work", status: "completed", text: "verified" }]);
  const invalid = structuredClone(state);
  invalid.tasks[1].continuations[0].input = "altered";
  assert.throws(() => validateCoordinationSnapshot(invalid, "stage"), /continuation/u);
  await runtime.close();
  const resumed = await CoordinationRuntime.resume(config);
  t.after(() => resumed.close());
  assert.deepEqual(await resumed.wait(), state);
  assert.equal(writes, 1);
  assert.equal(childRequests.length, 3);
});

test("unknown tool effects prevent stage delivery and replay even after a recorded submit_result", async (t) => {
  const sessions = new InMemorySessionStore();
  let calls = 0;
  const worker = application(
    sessions,
    async function* () {
      if (++calls === 1) yield call("unsafe", "uncertain", {});
      else yield call("stage", "submit_result", { partial: true, summary: "unverified" });
    },
    { partialResults: true },
    [
      {
        name: "uncertain",
        description: "Unknown outcome",
        inputSchema: { type: "object", properties: {} },
        async execute() {
          throw new MayError("TOOL_EFFECT_UNKNOWN", "No receipt");
        },
      },
    ],
  );
  const lead = {
    version: "v1",
    async execute(_execution, context) {
      await context.delegate("start", [child]);
      return { yielded: true };
    },
    async recover() {
      return { status: "yielded" };
    },
  };
  const config = { id: "unknown", policy, store: new InMemoryCoordinationStore(), agents: { lead, worker } };
  const runtime = await CoordinationRuntime.create({ ...config, tasks: [root] });
  t.after(() => runtime.close());
  const state = await runtime.wait();
  assert.equal(calls, 2);
  assert.equal(state.tasks[1].status, "recovery-required");
  assert.equal(state.tasks[1].output, undefined);
  assert.equal(state.tasks[0].status, "waiting");
  assert.match(state.tasks[1].detail, /effects/u);
  await runtime.close();
  const resumed = await CoordinationRuntime.resume(config);
  t.after(() => resumed.close());
  assert.equal((await resumed.wait()).tasks[1].status, "recovery-required");
  assert.equal(calls, 2);
});

test("lost stage and continuation acknowledgements recover by turn identity without replay", async (t) => {
  for (const point of ["stage-outcome", "continuation-dispatch", "continuation-input"]) {
    const durable = new InMemoryCoordinationStore();
    const sessions = new InMemorySessionStore();
    let injected = false;
    let childCalls = 0;
    let parentCalls = 0;
    const lead = application(
      sessions,
      async function* () {
        if (++parentCalls === 1) yield call("delegate", "delegate_tasks", { tasks: [child] });
        else if (parentCalls === 2)
          yield call("more", "continue_delegated_task", { taskId: child.id, input: "verify once" });
        else yield response("ready");
      },
      { delegation: true, delegationOptions: { waitPolicy: "all" } },
    );
    const worker = application(
      {
        read: (id) => sessions.read(id),
        async append(event) {
          await sessions.append(event);
          if (
            !injected &&
            point === "continuation-input" &&
            event.type === "input.submitted" &&
            event.inputId.endsWith(":1")
          ) {
            injected = true;
            throw new Error("Lost Session acknowledgement");
          }
        },
      },
      async function* () {
        if (++childCalls === 1) yield call("stage", "submit_result", { summary: "recorded" });
        else yield response("verified");
      },
      { partialResults: true },
    );
    const config = { id: point, agents: { lead, worker }, policy: { ...policy, authorizeContinuation: () => true } };
    const runtime = await CoordinationRuntime.create({
      ...config,
      tasks: [root],
      store: {
        async acquire(id) {
          const journal = await durable.acquire(id);
          return {
            ...journal,
            async commit(snapshot, revision) {
              const task = snapshot.tasks[1];
              if (
                !injected &&
                task &&
                ((point === "stage-outcome" && task.output?.partial) ||
                  (point === "continuation-dispatch" && task.turn === 1 && task.status === "running"))
              ) {
                injected = true;
                if (point === "continuation-dispatch") await journal.commit(snapshot, revision);
                throw new Error("Lost coordination acknowledgement");
              }
              await journal.commit(snapshot, revision);
            },
          };
        },
      },
    });
    if (point === "continuation-input") assert.equal((await runtime.wait()).tasks[1].status, "recovery-required");
    else await assert.rejects(runtime.wait(), /acknowledgement/u);
    await runtime.close();
    const resumed = await CoordinationRuntime.resume({ ...config, store: durable });
    t.after(() => resumed.close());
    const [parent, task] = (await resumed.wait()).tasks;
    assert.equal(injected, true);
    assert.equal(task.turn, 1);
    assert.equal(task.continuations[0].output.text, "recorded");
    assert.equal(task.status, point === "continuation-input" ? "recovery-required" : "completed");
    assert.equal(parent.status, point === "continuation-input" ? "waiting" : "completed");
    assert.equal(childCalls, point === "continuation-input" ? 1 : 2);
    assert.equal(parentCalls, point === "continuation-input" ? 2 : 3);
    const events = await sessions.read(task.sessionId);
    assert.equal(events.filter((event) => event.type === "input.submitted").length, 2);
  }
});

test("continuation rejects a denied, unverified, final or turn-exhausted child", async (t) => {
  for (const scenario of ["denied", "unverified", "final", "exhausted"]) {
    let starts = 0;
    const worker = {
      version: "v1",
      async execute() {
        starts++;
        return { text: "result", runId: "original", ...(scenario === "final" ? {} : { partial: true }) };
      },
      async recover() {
        return { status: "completed", output: { text: "mismatch", partial: true, runId: "other" } };
      },
    };
    const lead = {
      version: "v1",
      async execute({ task }, context) {
        if (!task.turn) {
          await context.delegate("start", [child]);
          return { yielded: true };
        }
        const expected = {
          denied: /authorization denied/u,
          unverified: /verify/u,
          final: /partial/u,
          exhausted: /turn remains/u,
        };
        await assert.rejects(context.continueDelegatedTask("next", "work", "new stage"), expected[scenario]);
        return { text: "refused" };
      },
      async recover() {
        return { status: "not-started" };
      },
    };
    const runtime = await CoordinationRuntime.create({
      id: scenario,
      store: new InMemoryCoordinationStore(),
      tasks: [root],
      agents: { lead, worker },
      policy: scenario === "denied" ? policy : { ...policy, authorizeContinuation: () => true },
      limits: { maxTaskTurns: scenario === "exhausted" ? 2 : 4 },
    });
    t.after(() => runtime.close());
    const state = await runtime.wait();
    assert.equal(state.tasks[0].output?.text, "refused", JSON.stringify(state.tasks[0]));
    assert.equal(state.tasks[1].continuations, undefined);
    assert.equal(starts, 1);
  }
});

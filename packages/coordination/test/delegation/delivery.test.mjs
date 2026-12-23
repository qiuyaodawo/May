import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import {
  DelegationConfigError,
  DelegationRecoveryError,
  SubagentRequestLedger,
  resolveSubagentConfiguration,
  withRequestBudget,
} from "../../dist/delegation/index.js";

import { usage, response, worker, delegate, progress, runDelegation } from "./delivery-fixture.mjs";

test("child call exhaustion returns progress to the main Run and leaves its final call available", async (t) => {
  const requests = [];
  let attempts = 0;
  const { run, host } = await runDelegation(
    t,
    { maxModelCalls: 3, reserveMainCalls: 1 },
    async function* (request) {
      requests.push(request);
      yield requests.length === 1 ? delegate() : response("Verified A");
    },
    async function* () {
      attempts++;
      yield response("", progress, { id: "save", name: "write", input: { path: "candidate.txt", content: "A" } });
    },
  );
  assert.equal((await run.result).message.content[0].text, "Verified A");
  assert.equal(attempts, 1);
  assert.equal(requests.length, 2);
  assert.match(JSON.stringify(requests[1].messages.at(-1)), /Found candidate A/u);
  assert.match(JSON.stringify(requests[1].messages.at(-1)), /Host record:.*candidate\.txt/u);
  assert.equal(await readFile(join(host.options.workspace, "candidate.txt"), "utf8"), "A");
  const [parent, child] = host.requestState().tasks;
  assert.equal(child.status, "failed");
  assert.deepEqual(child.changedFiles, ["candidate.txt"]);
  const events = await host.options.store.read(child.sessionId);
  assert.equal(events.find((e) => e.type === "run.failed").error.code, "DELIVERY_RESERVE_CALLS");
  assert.match(child.detail, /reserved for final delivery/u);
  assert.equal(child.progress, "Found candidate A");
  assert.deepEqual(child.accounting, { modelCalls: 1, totalTokens: 5, usageComplete: true });
  assert.deepEqual(parent.accounting, { modelCalls: 2, totalTokens: 10, usageComplete: true });
  assert.equal(host.listRequests()[0].tasks[1].progress, child.progress);
  assert.equal(host.requestState().budget.modelCalls, 3);
});

test("child tool responses expose shared and local headroom without changing the Session", async (t) => {
  const inputs = [];
  let mainCalls = 0;
  const { run, host } = await runDelegation(
    t,
    {
      maxModelCalls: 4,
      reserveMainCalls: 1,
      maxTotalTokens: 1000,
      reservationTokens: 10,
      reserveMainTokens: 10,
      runBudget: { maxSteps: 3, maxDurationMs: 60000 },
    },
    async function* () {
      yield ++mainCalls === 1 ? delegate() : response("done");
    },
    async function* (input) {
      inputs.push(input);
      yield inputs.length === 1 ? response("", progress) : response("final candidate");
    },
  );
  await run.result;
  assert.equal(inputs.length, 2);
  const note = inputs[1].messages.at(-1).content.at(-1).text;
  assert.match(note, /Shared request before this attempt/);
  assert.match(note, /calls=2 tokens=990/);
  assert.match(note, /steps=1 durationMs=\d+/);
  assert.match(note, /Return verified findings/);
  const child = host.requestState().tasks[1];
  const events = await host.options.store.read(child.sessionId);
  assert.doesNotMatch(
    JSON.stringify(events.filter((event) => event.type === "tool.completed")),
    /Shared request before this attempt/,
  );
});

test("concurrent child reservations and compaction share a single atomic token holdback", async (t) => {
  const workspace = await createTestDirectory(t, "coordination/delegation-reserve");
  const ledger = await SubagentRequestLedger.open(workspace, "reserve", {
    maxModelCalls: 8,
    reservationTokens: 5,
    maxTotalTokens: 10,
    reserveMainTokens: 5,
  });
  t.after(() => ledger.close());
  const results = await Promise.allSettled(["a", "b"].map((id) => ledger.external(id, async () => ({ usage }), id)));
  assert.equal(results.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal(results.find((item) => item.status === "rejected").reason.code, "DELIVERY_RESERVE_TOKENS");
  await ledger.external("final", async () => ({ usage }));
  assert.equal((await ledger.totals()).totalTokens, 10);
});

test("refused child reservations never open an eager provider stream", async (t) => {
  const workspace = await createTestDirectory(t, "coordination/delegation-eager");
  const ledger = await SubagentRequestLedger.open(workspace, "eager", {
    maxModelCalls: 2,
    reservationTokens: 5,
    reserveMainCalls: 1,
  });
  t.after(() => ledger.close());
  await ledger.external("first", async () => ({ usage }));
  let openings = 0;
  const child = withRequestBudget(
    {
      stream() {
        openings++;
        throw new Error("Unexpected provider call");
      },
    },
    () => ledger,
    worker.id,
  );
  await assert.rejects(
    Array.fromAsync(child.stream({}, { modelCallId: "eager", signal: new AbortController().signal })),
    /reserved for final delivery/u,
  );
  assert.equal(openings, 0);
  assert.equal((await ledger.totals()).modelCalls, 1);
});

test("main reservations must fit inside configured request limits", () => {
  for (const settings of [
    { reserveMainCalls: -1 },
    { reserveMainTokens: 1 },
    { reserveMainDurationMs: 0.1 },
    { reserveMainCalls: 1, maxModelCalls: 1 },
    { reserveMainDurationMs: 100, limits: { maxDurationMs: 100 } },
  ])
    assert.throws(() => resolveSubagentConfiguration(settings), DelegationConfigError);
});

test(
  "background cancellation exposes partial progress and refuses to replay uncertain effects",
  { timeout: 15000 },
  async (t) => {
    const started = Promise.withResolvers();
    let effects = 0;
    const wait = {
      name: "wait_for_result",
      description: "Wait for an operation",
      inputSchema: { type: "object" },
      async execute(_input, call) {
        effects++;
        started.resolve();
        await new Promise((_, reject) => {
          call.signal.addEventListener("abort", () => reject(call.signal.reason), { once: true });
        });
      },
    };
    const requests = [];
    const { run, host } = await runDelegation(
      t,
      { background: true },
      async function* (request) {
        requests.push(request);
        const input = { taskId: worker.id };
        switch (requests.length) {
          case 1:
            yield delegate(true);
            break;
          case 2:
            await started.promise;
            yield response("", { id: "status", name: "delegation_status", input: {} });
            break;
          case 3:
            yield response("", { id: "check", name: "check_delegated_task", input });
            break;
          case 4:
            yield response("", { id: "stop", name: "cancel_delegated_task", input });
            break;
          default:
            yield response("Parent finished");
        }
      },
      async function* () {
        yield response("", progress, { id: "pending", name: wait.name, input: {} });
      },
      [wait],
    );
    await assert.rejects(run.result, (error) => {
      assert.ok(error instanceof DelegationRecoveryError, String(error));
      assert.deepEqual(error.taskIds, [worker.id]);
      assert.equal(error.requestId, run.requestId);
      return true;
    });
    assert.equal(effects, 1);
    assert.equal(host.requestState().status, "recovery-required");
    assert.match(JSON.stringify(requests[2].messages.at(-1)), /Found candidate A/u);
    assert.match(JSON.stringify(requests[3].messages.at(-1)), /running/u);
    assert.match(JSON.stringify(requests[4].messages.at(-1)), /cancelling|recovery-required/u);
    assert.equal(host.isRunning, false);
    const finding = "Verified the operation stopped after its sole invocation";
    const updated = await host.resolveRecovery(run.requestId, worker.id, finding, {
      status: "cancelled",
      detail: finding,
    });
    assert.equal(updated.status, "cancelled");
    assert.equal(updated.tasks[1].progress, progress.input.summary);
    assert.equal(updated.tasks[1].accounting.modelCalls, 1);
    assert.equal(host.requestState().tasks[1].detail, finding);
    assert.equal(effects, 1);
  },
);

test("the delivery window rejects delegation without creating a child or yielding", async (t) => {
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  let childCalls = 0;
  let mainCalls = 0;
  const { run, host } = await runDelegation(
    t,
    { limits: { maxDurationMs: 120000 }, reserveMainDurationMs: 60000 },
    async function* () {
      if (++mainCalls === 1) {
        clock.mock.mockImplementation(() => now + 60000);
        yield delegate();
      } else yield response("Finished directly");
    },
    async function* () {
      childCalls++;
      yield response("Unexpected child call");
    },
  );
  assert.equal((await run.result).message.content[0].text, "Finished directly");
  assert.equal(mainCalls, 2);
  assert.equal(childCalls, 0);
  assert.equal(host.requestState().tasks.length, 1);
  const events = await host.options.store.read("parent");
  assert.equal(events.find((e) => e.type === "tool.failed").error.code, "DELEGATION_NO_TIME");
  assert.equal(
    events.some((e) => e.type === "run.yielded"),
    false,
  );
});

test("reserved time bounds the live shell and leaves the parent a settled timeout", { timeout: 60000 }, async (t) => {
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  let mainCalls = 0;
  const childInputs = [];
  const { run, host } = await runDelegation(
    t,
    {
      reserveMainDurationMs: 120000,
      runBudget: { maxDurationMs: 300000 },
    },
    async function* () {
      yield ++mainCalls === 1 ? delegate() : response("integrated");
    },
    async function* (input) {
      childInputs.push(input);
      if (childInputs.length === 1) {
        elapsed = 285000;
        yield response("", progress, {
          id: "compute",
          name: "shell",
          input: { command: 'node -e "setInterval(()=>{}, 1000)"', timeoutMs: 120000 },
        });
      } else yield response("partial results");
    },
  );
  assert.equal((await run.result).message.content[0].text, "integrated");
  assert.equal(mainCalls, 2);
  assert.equal(childInputs.length, 2);
  const child = host.requestState().tasks[1];
  assert.equal(child.status, "completed");
  const events = await host.options.store.read(child.sessionId);
  const failed = events.find((event) => event.type === "tool.failed" && event.call.name === "shell");
  assert.equal(failed?.error.code, "CODING_TOOL_COMMAND_TIMEOUT");
  assert.match(failed.error.message, /exceeded 5000ms/);
  assert.equal(
    events.some((event) => event.type === "run.budget.exceeded"),
    false,
  );
});

test("a child inside its cleanup interval returns progress without a new attempt or shell", async (t) => {
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  const mainInputs = [];
  let attempts = 0;
  const { run, host } = await runDelegation(
    t,
    { reserveMainDurationMs: 120000, runBudget: { maxDurationMs: 300000 } },
    async function* (request) {
      mainInputs.push(request);
      yield mainInputs.length === 1 ? delegate() : response("recovered");
    },
    async function* () {
      attempts++;
      elapsed = 295000;
      yield response("", progress, {
        id: "no-launch",
        name: "shell",
        input: { command: "echo unwanted > candidate.txt" },
      });
    },
  );
  assert.equal((await run.result).message.content[0].text, "recovered");
  assert.equal(attempts, 1);
  assert.match(JSON.stringify(mainInputs[1].messages.at(-1)), /Found candidate A/);
  const events = await host.options.store.read(host.requestState().tasks[1].sessionId);
  assert.equal(events.find((e) => e.type === "run.failed").error.code, "DELIVERY_RESERVE_DURATION");
  await assert.rejects(readFile(join(host.options.workspace, "candidate.txt")), { code: "ENOENT" });
});

test("two foreground grandchildren time out during tools and identify the blocked leaves without replay", async (t) => {
  const duration = 300_000;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  const effects = [];
  const pending = {
    name: "await_effect",
    description: "Begin a tracked operation",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    async execute({ id }, call) {
      effects.push(id);
      const stop = Promise.withResolvers();
      call.signal.addEventListener("abort", () => stop.reject(call.signal.reason), { once: true });
      // Advance only after both leaf tools have started and can observe cancellation.
      if (effects.length === 2) {
        elapsed += duration;
        t.mock.timers.tick(duration);
      }
      return stop.promise;
    },
  };
  const leaves = ["first", "second"].map((id) => ({ id, agent: "worker", input: id, files: [] }));
  let mainCalls = 0;
  const calls = [];
  const { run, host } = await runDelegation(
    t,
    { runBudget: { maxDurationMs: duration } },
    async function* () {
      mainCalls++;
      yield delegate();
    },
    async function* (request) {
      const brief = request.messages.find((message) => message.role === "user").content[0].text;
      calls.push(brief);
      if (brief === worker.input) {
        yield response("", { id: "split", name: "delegate_tasks", input: { tasks: leaves } });
      } else {
        yield response("", { id: "work", name: pending.name, input: { id: brief } });
      }
    },
    [pending],
  );
  await assert.rejects(run.result, (error) => {
    assert.ok(error instanceof DelegationRecoveryError, String(error));
    assert.equal(error.requestId, run.requestId);
    assert.deepEqual(error.taskIds, ["first", "second"]);
    return true;
  });
  const state = host.requestState();
  assert.equal(state.status, "recovery-required");
  assert.deepEqual(
    state.tasks.map((task) => task.status),
    ["waiting", "waiting", "recovery-required", "recovery-required"],
  );
  for (const task of state.tasks.slice(2)) {
    const events = await host.options.store.read(task.sessionId);
    assert.equal(events.find((event) => event.type === "run.budget.exceeded")?.dimension, "durationMs");
    assert.equal(events.filter((event) => event.type === "run.failed").length, 1);
    assert.equal(events.filter((event) => event.type === "tool.failed").length, 1);
    assert.match(task.detail, /Interrupted tool effects/u);
  }
  assert.equal(mainCalls, 1);
  assert.deepEqual(calls.sort(), [worker.input, "first", "second"]);
  assert.deepEqual(effects.sort(), ["first", "second"]);
  assert.equal(host.isRunning, false);
});

test("a foreground child reaching its duration limit after a settled tool wakes the parent with a known failure", async (t) => {
  const duration = 300_000;
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  const finish = {
    name: "finish_check",
    description: "Complete a bounded check",
    inputSchema: { type: "object" },
    async execute() {
      // The operation returns normally. The next model admission checks the elapsed budget.
      elapsed += duration;
      return { verified: true };
    },
  };
  const requests = [];
  let childCalls = 0;
  const { run, host } = await runDelegation(
    t,
    { runBudget: { maxDurationMs: duration } },
    async function* (request) {
      requests.push(request);
      yield requests.length === 1 ? delegate() : response("Finished after verifying partial work");
    },
    async function* () {
      childCalls++;
      yield response("", progress, { id: "finish", name: finish.name, input: {} });
    },
    [finish],
  );
  assert.equal((await run.result).message.content[0].text, "Finished after verifying partial work");
  assert.equal(requests.length, 2);
  assert.equal(childCalls, 1);
  const [parent, child] = host.requestState().tasks;
  assert.equal(parent.status, "completed");
  assert.equal(child.status, "failed");
  const events = await host.options.store.read(child.sessionId);
  const completed = events.findIndex((event) => event.type === "tool.completed" && event.call.id === "finish");
  const budget = events.findIndex((event) => event.type === "run.budget.exceeded" && event.dimension === "durationMs");
  assert.ok(completed >= 0 && budget > completed);
  assert.equal(events.filter((event) => event.type === "tool.failed").length, 0);
  const wake = JSON.stringify(requests[1].messages.at(-1));
  assert.match(wake, /durationMs/u);
  assert.match(wake, /Found candidate A/u);
});

test("unreported child usage remains blocked even when the parent reserved a call", async (t) => {
  const workspace = await createTestDirectory(t, "coordination/delegation-unknown");
  const ledger = await SubagentRequestLedger.open(workspace, "unknown", {
    maxModelCalls: 2,
    reservationTokens: 5,
    reserveMainCalls: 1,
  });
  t.after(() => ledger.close());
  const child = withRequestBudget(
    {
      async *stream() {
        yield { type: "text.delta", text: "interrupted" };
      },
    },
    () => ledger,
    worker.id,
  );
  await Array.fromAsync(child.stream({}, { modelCallId: "unfinished", signal: new AbortController().signal }));
  await assert.rejects(
    ledger.external("final", async () => ({ usage })),
    /unknown model usage/u,
  );
  const { calls } = await ledger.snapshot();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].reservation.taskId, worker.id);
  assert.equal(calls[0].status, "unknown");
});

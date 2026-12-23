import assert from "node:assert/strict";
import test from "node:test";
import { delegate, runDelegation, response, worker, progress } from "./delivery-fixture.mjs";
import { resolveSubagentConfiguration } from "../../dist/delegation/index.js";
import { StageDelivery } from "../../dist/delegation/subagent-delivery.js";

const stages = {
  maxModelCalls: 20,
  reserveMainCalls: 2,
  defaultBudget: { softModelCalls: 8 },
  scheduling: { waitPolicy: "batch", batchWindowMs: 5000, admission: "adaptive", strategy: "auto" },
};
const submit = (summary, partial = true) =>
  response("", { id: "submit", name: "submit_result", input: { summary, partial } });

test(
  "stopping a redundant child lets the outstanding call settle without executing its tools",
  { timeout: 20000 },
  async (t) => {
    const started = Promise.withResolvers();
    const answer = Promise.withResolvers();
    let parentTurns = 0;
    let lateEffects = 0;
    const { run, host } = await runDelegation(
      t,
      stages,
      async function* () {
        if (++parentTurns === 1)
          yield response("", {
            id: "split",
            name: "delegate_tasks",
            input: {
              waitPolicy: "any",
              tasks: [
                { ...worker, id: "slow", input: "slow worker", files: [] },
                { ...worker, id: "fast", input: "fast worker", files: [] },
              ],
            },
          });
        else if (parentTurns === 2)
          yield response("", { id: "stop", name: "cancel_delegated_task", input: { taskId: "slow" } });
        else {
          answer.resolve();
          yield response("use fast result");
        }
      },
      async function* (request, options) {
        if (JSON.stringify(request.messages).includes("fast worker")) {
          await started.promise;
          yield response("answer ready");
          return;
        }
        started.resolve();
        await Promise.race([
          answer.promise,
          new Promise((resolve) => options.signal.addEventListener("abort", resolve, { once: true })),
        ]);
        options.signal.throwIfAborted();
        yield response("", { id: "late", name: "effect", input: {} });
      },
      [
        {
          name: "effect",
          description: "late write",
          inputSchema: { type: "object" },
          async execute() {
            lateEffects++;
            return "done";
          },
        },
      ],
    );
    try {
      await run.result;
      const state = host.requestState();
      assert.equal(state.tasks.find((task) => task.id === "slow").status, "cancelled");
      assert.equal(lateEffects, 0);
      assert.equal(state.budget.modelCalls, 5);
      assert.equal(state.budget.usageComplete, true);
      assert.equal(state.status, "completed");
    } finally {
      answer.resolve();
    }
  },
);

test(
  "a whole-request stop interrupts even a child waiting for a targeted cancellation to settle",
  { timeout: 20000 },
  async (t) => {
    const started = Promise.withResolvers();
    const stopping = Promise.withResolvers();
    const aborts = [];
    let turns = 0;
    async function* awaitingAbort(_request, { signal }) {
      if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      aborts.push(signal.reason);
      signal.throwIfAborted();
    }
    const { run, host } = await runDelegation(
      t,
      { ...stages, background: true },
      async function* (request, options) {
        if (++turns === 1) yield delegate(true);
        else if (turns === 2) {
          await started.promise;
          yield response("", { id: "stop", name: "cancel_delegated_task", input: { taskId: worker.id } });
        } else {
          stopping.resolve();
          yield* awaitingAbort(request, options);
        }
      },
      async function* (request, options) {
        started.resolve();
        yield* awaitingAbort(request, options);
      },
    );
    await stopping.promise;
    assert.equal(aborts.length, 0);
    run.cancel("user stop");
    await assert.rejects(run.result);
    assert.equal(aborts.length, 2);
    assert.equal(host.requestState().tasks[1].status, "cancelled");
  },
);

test("partial child reuses the verified Session, renews its soft budget and re-reads before writing", async (t) => {
  const parent = [];
  const child = [];
  const { run, host } = await runDelegation(
    t,
    stages,
    async function* (input) {
      parent.push(input);
      if (parent.length === 1) yield delegate();
      else if (parent.length === 2)
        yield response("", {
          id: "more",
          name: "continue_delegated_task",
          input: { taskId: worker.id, input: "verify A" },
        });
      else yield response("done");
    },
    async function* (input) {
      child.push(input);
      if (child.length === 1)
        yield response("", { id: "save", name: "write", input: { path: "candidate.txt", content: "A" } });
      else if (child.length === 2) yield submit("first stage");
      else if (child.length === 3)
        yield response("", { id: "stale", name: "write", input: { path: "candidate.txt", content: "B" } });
      else yield submit("verified A", false);
    },
  );
  await run.result;
  assert.equal(parent.length, 3);
  assert.match(JSON.stringify(parent[1].messages), /first stage/);
  assert.match(JSON.stringify(parent[2].messages), /verified A/);
  assert.equal(child.length, 4);
  assert.match(JSON.stringify(child[2].messages), /verify A/);
  assert.match(JSON.stringify(child[2].messages.at(-1)), /request 1 of 8/);
  assert.match(JSON.stringify(child[3].messages), /has not read/);
  const [, task] = host.requestState().tasks;
  const history = await host.options.store.read(task.sessionId);
  assert.equal(history.filter((e) => e.type === "run.yielded").length, 2);
  assert.doesNotMatch(JSON.stringify(history), /Host child budget/);
  assert.deepEqual(task.changedFiles, ["candidate.txt"]);
  assert.equal(task.partial, undefined);
  assert.equal(task.accounting.modelCalls, 4);
  assert.equal(host.listRequests()[0].budget.modelCalls, 7);
});

test("role soft limits override defaults and deny stale tool calls at mandatory delivery", async (t) => {
  const inputs = [];
  let main = 0;
  const { run, host } = await runDelegation(
    t,
    { ...stages, roles: { worker: { budget: { softModelCalls: 2, finalizeMultiplier: 1.5 } } } },
    async function* () {
      yield ++main === 1 ? delegate() : response("done");
    },
    async function* (input) {
      inputs.push(input);
      if (inputs.length < 3) yield response("", { ...progress, id: "note" + inputs.length });
      else if (inputs.length === 3)
        yield response("", { id: "stale", name: "write", input: { path: "candidate.txt", content: "late" } });
      else yield submit("use prior progress");
    },
  );
  await run.result;
  assert.match(JSON.stringify(inputs[0].messages), /request 1 of 2/);
  assert.match(JSON.stringify(inputs[1].messages), /Finish the current step/);
  assert.deepEqual(
    inputs[2].tools.map((tool) => tool.name),
    ["submit_result"],
  );
  assert.deepEqual(
    inputs[3].tools.map((tool) => tool.name),
    ["submit_result"],
  );
  const [, task] = host.requestState().tasks;
  assert.equal(task.partial, true);
  assert.equal(task.changedFiles, undefined);
  assert.equal(task.output, "use prior progress");
});

test("known budget stop retains a durable limitedBy without treating a delivered parent as failed", async (t) => {
  let main = 0;
  const { run, host } = await runDelegation(
    t,
    { maxModelCalls: 3, reserveMainCalls: 1 },
    async function* () {
      yield ++main === 1 ? delegate() : response("done");
    },
    async function* () {
      yield response("", progress);
    },
  );
  await run.result;
  assert.equal(host.listRequests()[0].tasks[1].limitedBy, "DELIVERY_RESERVE_CALLS");
  assert.equal(host.requestState().status, "completed");
});

test("soft budget configuration and repeated read detection preserve pending server interactions", () => {
  for (const budget of [
    { softModelCalls: 0 },
    { softModelCalls: 1, finalizeMultiplier: 0.5 },
    { softModelCalls: 1, warningThresholds: [1] },
  ])
    assert.throws(() => resolveSubagentConfiguration({ defaultBudget: budget }));
  const messages = [1, 2, 3].flatMap((i) => [
    { role: "assistant", content: [], toolCalls: [{ id: String(i), name: "read", input: { path: "f" } }] },
    { role: "tool", name: "read", toolCallId: String(i), content: [{ type: "text", text: "ok" }] },
  ]);
  const input = { messages, tools: [{ name: "read" }, { name: "submit_result" }] };
  const paused = {
    ...input,
    messages: [...messages, { role: "assistant", content: [], continuation: "server-tool-pause" }],
  };
  const budget = { used: { steps: 4, modelCalls: 4 }, remaining: { steps: 10 }, finalizing: false };
  const delivery = new StageDelivery({ softModelCalls: 8 });
  assert.equal(delivery.before(paused, budget), paused);
  assert.deepEqual(delivery.before(input, budget).tools, [{ name: "submit_result" }]);
  messages[1].content[0].text = "old";
  const changed = new StageDelivery({ softModelCalls: 8 });
  assert.deepEqual(changed.before(input, budget).tools, input.tools);
});

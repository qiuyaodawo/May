import assert from "node:assert/strict";
import test from "node:test";
import {
  CoordinationRuntime,
  InMemoryCoordinationStore,
  createDelegationTool,
  validateCoordinationSnapshot,
} from "../dist/index.js";

const policy = { version: "v1", authorize: () => true, authorizeDelegation: () => true };
const child = (id) => ({ id, agent: "worker", input: id });
const root = { id: "root", agent: "lead", input: "Start work" };
const notStarted = async () => ({ status: "not-started" });
const yielded = { yielded: true };

async function create(t, lead, worker, options = {}) {
  const runtime = await CoordinationRuntime.create({
    id: "wait",
    store: new InMemoryCoordinationStore(),
    agents: {
      lead: { version: "v1", execute: lead, recover: notStarted },
      worker: { version: "v1", execute: worker, recover: notStarted },
    },
    limits: { maxConcurrent: 1 },
    tasks: [root],
    policy,
    ...options,
  });
  t.after(() => runtime.close());
  return runtime;
}

test("any releases a single slot back to the parent, which explicitly collects the rest once", async (t) => {
  const order = [];
  let stale;
  const runtime = await create(
    t,
    async ({ task, wakeResults }, context) => {
      order.push(task.id);
      if (task.turn === 0) {
        stale = context;
        await context.delegate("work", [child("a"), child("b")], { waitPolicy: "any" });
        return yielded;
      }
      if (task.turn === 1) {
        assert.deepEqual(
          wakeResults.map((entry) => entry.taskId),
          ["a"],
        );
        assert.deepEqual(task.pendingChildren, ["b"]);
        await assert.rejects(stale.waitForDelegatedTasks("stale", ["b"]), /no longer active/u);
        await assert.rejects(context.waitForDelegatedTasks("bad", ["root"]), /direct delegated child/u);
        await context.waitForDelegatedTasks("rest", ["b"]);
        await context.waitForDelegatedTasks("rest", ["b"]);
        await assert.rejects(context.waitForDelegatedTasks("rest", ["a"]), /different input/u);
        return yielded;
      }
      assert.deepEqual(
        wakeResults.map((entry) => entry.taskId),
        ["b"],
      );
      assert.equal(task.pendingChildren, undefined);
      return { text: "ready" };
    },
    async ({ task }) => {
      order.push(task.id);
      return { text: task.id };
    },
  );
  const state = await runtime.wait();
  assert.equal(state.tasks[0].output?.text, "ready");
  assert.deepEqual(order, ["root", "a", "root", "b", "root"]);
});

test("first-success skips refused and partial outcomes, falling back to all if none succeed", async (t) => {
  for (const succeeds of [true, false]) {
    const launched = [];
    const runtime = await create(
      t,
      async ({ task, wakeResults }, context) => {
        if (task.turn === 0) {
          await context.delegate("work", ["refused", "partial", "winner", "unneeded"].map(child), {
            waitPolicy: "first-success",
          });
          return yielded;
        }
        assert.deepEqual(
          wakeResults.map((entry) => entry.status),
          succeeds ? ["failed", "completed", "completed"] : ["failed", "completed", "failed", "failed"],
        );
        assert.equal(wakeResults[0].limitedBy, "DELEGATION_NO_TIME");
        assert.equal(wakeResults[1].output.partial, true);
        return { text: "done" };
      },
      async ({ task }) => {
        launched.push(task.id);
        if (task.id === "partial") return { text: "one stage", partial: true, runId: "run" };
        if (!succeeds) throw new Error("failed");
        return { text: task.id };
      },
      {
        policy: {
          ...policy,
          checkDispatch: ({ id }) => (id === "refused" ? "DELEGATION_NO_TIME: deadline" : undefined),
        },
      },
    );
    const state = await runtime.wait();
    assert.equal(state.tasks[0].output?.text, "done");
    assert.equal(state.tasks[1].inbox, undefined);
    assert.deepEqual(launched, succeeds ? ["partial", "winner"] : ["partial", "winner", "unneeded"]);
    assert.equal(state.tasks.at(-1).status, succeeds ? "cancelled" : "failed");
  }
});

test("batch persists one deadline, coalesces multiple results and wakes despite a blocked child", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 5000 });
  const gated = Promise.withResolvers();
  const runtime = await create(
    t,
    async ({ task, wakeResults }, context) => {
      if (task.turn === 0) {
        await context.delegate("work", ["a", "b", "slow"].map(child), { waitPolicy: "batch", batchWindowMs: 50 });
        return yielded;
      }
      assert.deepEqual(
        wakeResults.map(({ taskId }) => taskId),
        ["a", "b"],
      );
      assert.deepEqual(task.pendingChildren, ["slow"]);
      return { text: "outcomes" };
    },
    async ({ task }, context) => {
      if (task.id === "slow") {
        await new Promise((resolve) => context.signal.addEventListener("abort", resolve, { once: true }));
        return { text: "late" };
      }
      if (task.id === "b") await gated.promise;
      return { text: task.id };
    },
    { limits: { maxConcurrent: 3 } },
  );
  const result = runtime.wait();
  for await (const event of runtime.events) {
    if (event.type === "state.changed" && event.snapshot.tasks[0].batchDeadline) break;
  }
  await runtime.start();
  assert.equal(runtime.snapshot().tasks[0].batchDeadline, 5050);
  t.mock.timers.tick(49);
  gated.resolve();
  for await (const event of runtime.events) {
    if (event.type === "state.changed" && event.snapshot.tasks[2]?.status === "completed") break;
  }
  await runtime.start();
  assert.equal(runtime.snapshot().tasks[0].batchDeadline, 5050);
  t.mock.timers.tick(1);
  const snapshot = await result;
  assert.equal(snapshot.tasks[0].output?.text, "outcomes");
  assert.equal(snapshot.tasks[0].batchDeadline, undefined);
  assert.equal(snapshot.tasks.at(-1).status, "cancelled");
  assert.equal(snapshot.tasks.at(-1).output.text, "late");
});

test("a batch timer prevents false quiescence and survives a close and resume", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100 });
  const store = new InMemoryCoordinationStore();
  const lead = async ({ task }, context) => {
    if (task.turn === 0) {
      await context.delegate("first", [child("ready"), child("pending")], { waitPolicy: "batch", batchWindowMs: 100 });
      return yielded;
    }
    return { text: "resumed" };
  };
  const worker = async ({ task }) => {
    if (task.id === "pending") throw new Error("unresolved effects");
    return { text: "ready" };
  };
  const agents = {
    lead: { version: "v1", execute: lead, recover: notStarted },
    worker: {
      version: "v1",
      execute: worker,
      recover: async () => ({ status: "recovery-required", detail: "unresolved effects" }),
    },
  };
  const runtime = await create(t, lead, worker, { store, agents });
  await runtime.start();
  for await (const event of runtime.events) {
    if (event.type === "state.changed" && event.snapshot.tasks[2]?.status === "recovery-required") break;
  }
  await runtime.close();
  t.mock.timers.tick(40);
  const resumed = await CoordinationRuntime.resume({ id: "wait", store, agents, policy });
  t.after(() => resumed.close());
  const done = resumed.wait();
  await resumed.start();
  t.mock.timers.tick(59);
  await resumed.start();
  assert.equal(resumed.snapshot().tasks[0].status, "waiting");
  assert.equal(resumed.snapshot().tasks[0].batchDeadline, 200);
  t.mock.timers.tick(1);
  assert.equal((await done).tasks[0].output?.text, "resumed");
});

test("cancelling a batch wait cannot restart the parent and invalid journals fail closed", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 50 });
  const runtime = await create(
    t,
    async (_execution, context) => {
      await context.delegate("first", [child("a"), child("b")], { waitPolicy: "batch", batchWindowMs: 10 });
      return yielded;
    },
    async ({ task }, context) => {
      if (task.id === "b")
        await new Promise((resolve) => context.signal.addEventListener("abort", resolve, { once: true }));
      return { text: "done" };
    },
  );
  const done = runtime.wait();
  for await (const event of runtime.events) {
    if (event.type === "state.changed" && event.snapshot.tasks[0].batchDeadline) break;
  }
  const snapshot = structuredClone(runtime.snapshot());
  snapshot.tasks[0].batchDeadline = -1;
  assert.throws(() => validateCoordinationSnapshot(snapshot, "wait"), /deadline/u);
  await runtime.cancel("stop", "root");
  t.mock.timers.tick(20);
  const final = await done;
  assert.equal(final.tasks[0].status, "cancelled");
  assert.equal(final.tasks[0].turn, 0);
});

test("retrying the sole terminal child clears the previous window until the next outcome", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100 });
  const runtime = await create(
    t,
    async (_execution, context) => {
      await context.delegate("first", [child("a"), child("b")], { waitPolicy: "batch", batchWindowMs: 10 });
      return yielded;
    },
    async (_execution, context) => {
      context.signal.throwIfAborted();
      await new Promise((resolve) => context.signal.addEventListener("abort", resolve, { once: true }));
      return { text: "stopped" };
    },
    {
      policy: {
        ...policy,
        authorizeRetry: () => true,
        checkDispatch: ({ id, attempt }) => (id === "a" && !attempt ? "refused" : undefined),
      },
    },
  );
  const done = runtime.wait();
  for await (const event of runtime.events) {
    if (event.type === "state.changed" && event.snapshot.tasks[0].batchDeadline) break;
  }
  await runtime.retryTask("retry", "a", "The first dispatch was refused before starting");
  assert.equal(runtime.snapshot().tasks[0].batchDeadline, undefined);
  t.mock.timers.tick(20);
  assert.equal(runtime.snapshot().tasks[0].status, "waiting");
  await runtime.cancel("stop");
  assert.equal((await done).tasks[0].status, "cancelled");
});

test("wait selection is opt-in and an empty admission receipt never yields", async () => {
  const task = { tasks: [child("child")] };
  let options;
  const tool = createDelegationTool(
    {
      delegate: async (_id, _tasks, wait) => {
        options = wait;
        return { taskIds: [], deferred: [{ id: "child", reason: "budget" }] };
      },
    },
    () => assert.fail("empty receipt yielded"),
    { waitPolicy: "batch", batchWindowMs: 30, background: true },
  );
  const call = { idempotencyKey: "call", signal: new AbortController().signal };
  assert.throws(() => createDelegationTool({}, () => {}).parse({ ...task, waitPolicy: "any" }), /not enabled/u);
  assert.throws(() => tool.parse({ ...task, background: true, waitPolicy: "any" }), /cannot wait/u);
  assert.throws(() => tool.parse({ ...task, waitPolicy: "invalid" }), /Invalid/u);
  const receipt = await tool.execute(tool.parse(task), call);
  assert.equal(receipt.deferred[0].reason, "budget");
  assert.deepEqual(options, { waitPolicy: "batch", batchWindowMs: 30 });
  await tool.execute(tool.parse({ ...task, waitPolicy: "all" }), call);
  assert.deepEqual(options, { waitPolicy: "all" });
});

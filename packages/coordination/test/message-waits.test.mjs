import assert from "node:assert/strict";
import test from "node:test";
import { CoordinationRuntime, InMemoryCoordinationStore, coordinationInput } from "../dist/index.js";

const task = (id) => ({ id, agent: "worker", input: id });
const siblings = (sender, recipient) =>
  sender.parentTaskId !== undefined && sender.parentTaskId === recipient.parentTaskId;

function options(children, execute) {
  return {
    id: "message-waits",
    store: new InMemoryCoordinationStore(),
    policy: {
      version: "v1",
      authorize: () => true,
      authorizeDelegation: () => true,
      authorizeMessage: siblings,
      canSendToWaitingTask: siblings,
    },
    limits: { maxConcurrent: 1 },
    tasks: [task("parent")],
    agents: {
      worker: {
        version: "v1",
        recover: async () => ({ status: "recovery-required", detail: "Unconfirmed" }),
        async execute(execution, context) {
          if (execution.task.id !== "parent") return execute(execution, context);
          if (execution.task.turn === 0) {
            await context.delegate("spawn", children.map(task));
            return { yielded: true };
          }
          return { text: execution.wakeResults.map(({ status }) => status).join(",") };
        },
      },
    },
  };
}

test("a queued sibling can reply after waiting for its own children on the only slot", async (t) => {
  const config = options(["reader", "writer"], async ({ task: { id, turn }, messages }, context) => {
    if (id === "reader") {
      if (turn > 0) return { text: messages.map(({ text }) => text).join() };
      await context.waitForMessages("read");
      return { yielded: true };
    }
    if (id === "writer" && turn === 0) {
      await context.delegate("nested", [task("lookup")]);
      return { yielded: true };
    }
    if (id === "writer") await context.sendMessage("send", { toTaskId: "reader", text: "answer" });
    return { text: "done" };
  });
  const runtime = await CoordinationRuntime.create(config);
  t.after(() => runtime.close());
  const state = await runtime.wait();
  assert.equal(state.tasks[0].output.text, "completed,completed");
  assert.equal(state.tasks[1].output.text, "answer");
  assert.equal(state.messages[0].deliveredTurn, 1);
});

test("a mutual wait releases a peer that can then reply to the other waiter", async (t) => {
  const config = options(["alice", "bob"], async (execution, context) => {
    const { id, turn } = execution.task;
    if (turn === 0) {
      await context.waitForMessages(`wait-${id}`);
      return { yielded: true };
    }
    if (execution.messages.length) return { text: execution.messages[0].text };
    await context.sendMessage("reply", { toTaskId: id === "alice" ? "bob" : "alice", text: "received" });
    return { text: coordinationInput(execution).content[0].text };
  });
  const runtime = await CoordinationRuntime.create(config);
  t.after(() => runtime.close());
  const state = await runtime.wait();
  assert.equal(state.tasks[0].output.text, "completed,completed");
  const outputs = state.tasks.slice(1).map(({ output }) => output.text);
  assert.ok(outputs.includes("received"));
  assert.ok(outputs.some((text) => text.includes("without a reply")));
  assert.equal(state.messages.length, 1);
});

test("exhausting the quota wakes a waiter and still delivers the last accepted message", async (t) => {
  const calls = [];
  const config = options(["reader", "writer"], async (execution, context) => {
    calls.push(execution.task.id);
    if (execution.task.id === "writer") return { text: execution.messages[0].text };
    if (execution.task.turn > 0) return { text: coordinationInput(execution).content[0].text };
    await context.sendMessage("question", { toTaskId: "writer", text: "investigate" });
    await context.waitForMessages("read");
    return { yielded: true };
  });
  const runtime = await CoordinationRuntime.create({ ...config, limits: { ...config.limits, maxMessages: 1 } });
  t.after(() => runtime.close());
  const state = await runtime.wait();
  assert.deepEqual(calls, ["reader", "reader", "writer"]);
  assert.equal(state.tasks[0].output.text, "completed,completed");
  assert.match(state.tasks[1].output.text, /without a reply/);
  assert.equal(state.tasks[2].output.text, "investigate");
  assert.equal(state.messages.length, 1);
});

test("resume wakes a reader after the last possible sender completed without replying", async (t) => {
  const calls = [];
  const config = options(["reader", "silent"], async (execution, context) => {
    const { id, turn } = execution.task;
    calls.push([id, turn]);
    if (id === "silent") return { text: "done" };
    if (turn > 0) return { text: coordinationInput(execution).content[0].text };
    await context.waitForMessages("wait");
    return { yielded: true };
  });
  const interrupted = await CoordinationRuntime.create({
    ...config,
    store: {
      async acquire(id) {
        const journal = await config.store.acquire(id);
        return {
          ...journal,
          async commit(state, revision) {
            await journal.commit(state, revision);
            if (state.tasks[2]?.status === "completed") throw new Error("Lost acknowledgement");
          },
        };
      },
    },
  });
  try {
    await assert.rejects(interrupted.wait(), /Lost acknowledgement/);
  } finally {
    await interrupted.close();
  }
  const resumed = await CoordinationRuntime.resume(config);
  t.after(() => resumed.close());
  assert.equal(resumed.snapshot().tasks[1].status, "waiting");
  const state = await resumed.wait();
  assert.equal(state.tasks[0].output.text, "completed,completed");
  assert.match(state.tasks[1].output.text, /without a reply/);
  assert.deepEqual(calls, [
    ["reader", 0],
    ["silent", 0],
    ["reader", 1],
  ]);
});

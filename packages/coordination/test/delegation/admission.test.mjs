import assert from "node:assert/strict";
import test from "node:test";
import { response, progress, runDelegation } from "./delivery-fixture.mjs";

function batch(id, ...names) {
  return {
    id,
    name: "delegate_tasks",
    input: { tasks: names.map((name) => ({ id: name, input: name, agent: "worker", files: [] })) },
  };
}

for (const [code, limits] of [
  ["DELEGATION_NO_CALLS", { maxModelCalls: 4, reserveMainCalls: 2 }],
  ["DELEGATION_NO_TOKENS", { maxTotalTokens: 34, reservationTokens: 10, reserveMainTokens: 10 }],
]) {
  test(`${code} refuses a whole batch without yielding, spending or creating sessions`, async (t) => {
    let main = 0,
      child = 0;
    const { run, host } = await runDelegation(
      t,
      limits,
      async function* () {
        yield ++main === 1 ? response("", batch("split", "a", "b")) : response("done");
      },
      async function* () {
        child++;
        yield response("unexpected");
      },
    );
    await run.result;
    const events = await host.options.store.read("parent");
    assert.equal(events.find((e) => e.type === "tool.failed").error.code, code);
    assert.equal(
      events.some((e) => e.type === "run.yielded"),
      false,
    );
    assert.equal(child, 0);
    assert.equal(host.requestState().tasks.length, 1);
    assert.equal(host.requestState().budget.modelCalls, 2);
  });
}

test("a queued sibling keeps its first call even if the first worker tries to spend it", async (t) => {
  let main = 0;
  const visits = [];
  const { run, host } = await runDelegation(
    t,
    { limits: { maxConcurrent: 1 }, maxModelCalls: 4, reserveMainCalls: 1 },
    async function* () {
      yield ++main === 1 ? response("", batch("split", "a", "b")) : response("done");
    },
    async function* (req) {
      const name = req.messages.find((m) => m.role === "user").content[0].text;
      visits.push(name);
      yield name === "a" ? response("", progress) : response("done");
    },
  );
  await run.result;
  assert.deepEqual(visits, ["a", "b"]);
  assert.deepEqual(
    host.requestState().tasks.map((t) => t.accounting.modelCalls),
    [2, 1, 1],
  );
});

for (const maxModelCalls of [5, 6]) {
  test(`nested delegation includes the parent's wake-up at ${maxModelCalls} attempts`, async (t) => {
    let main = 0,
      branches = 0;
    const { run, host } = await runDelegation(
      t,
      { maxModelCalls, reserveMainCalls: 1 },
      async function* () {
        yield ++main === 1 ? response("", batch("first", "branch")) : response("done");
      },
      async function* (req) {
        const name = req.messages.find((m) => m.role === "user").content[0].text;
        yield name === "branch" && ++branches === 1 ? response("", batch("second", "leaf1", "leaf2")) : response("ok");
      },
    );
    await run.result;
    const tasks = host.requestState().tasks;
    assert.deepEqual(
      tasks.map((t) => t.id),
      maxModelCalls === 5 ? ["request", "branch"] : ["request", "branch", "leaf1", "leaf2"],
    );
    assert.equal(tasks[1].accounting.modelCalls, 2);
    assert.ok(tasks.every((task) => task.status === "completed"));
    const events = await host.options.store.read(tasks[1].sessionId);
    assert.equal(
      events.some((e) => e.type === "run.yielded"),
      maxModelCalls === 6,
    );
    assert.equal(
      events.some((e) => e.type === "tool.failed" && e.error.code === "DELEGATION_NO_CALLS"),
      maxModelCalls === 5,
    );
  });
}

test("two same-step batches cannot both spend the last child slot", async (t) => {
  let main = 0;
  const { run, host } = await runDelegation(
    t,
    { maxModelCalls: 3, reserveMainCalls: 1 },
    async function* () {
      yield ++main === 1 ? response("", batch("left", "a"), batch("right", "b")) : response("done");
    },
    async function* () {
      yield response("done");
    },
  );
  await run.result;
  assert.equal(host.requestState().tasks.length, 2);
  assert.equal(host.requestState().budget.modelCalls, 3);
  const events = await host.options.store.read("parent");
  assert.equal(events.filter((e) => e.type === "tool.failed" && e.error.code === "DELEGATION_NO_CALLS").length, 1);
});

test("authorization failure releases holds before a valid batch is admitted", async (t) => {
  let main = 0;
  const { run, host } = await runDelegation(
    t,
    { maxModelCalls: 4, reserveMainCalls: 1 },
    async function* () {
      main++;
      if (main === 1) {
        const denied = batch("denied", "a");
        denied.input.tasks[0].agent = "unknown";
        yield response("", denied);
      } else if (main === 2) yield response("", batch("allowed", "b"));
      else yield response("done");
    },
    async function* () {
      yield response("ok");
    },
  );
  await run.result;
  assert.deepEqual(
    host.requestState().tasks.map((t) => t.id),
    ["request", "b"],
  );
  assert.equal(host.requestState().budget.modelCalls, 4);
});

test("background dispatch protects both child startup and the next main call", async (t) => {
  let main = 0;
  const { run, host } = await runDelegation(
    t,
    { background: true, maxModelCalls: 2 },
    async function* () {
      const command = batch("start", "a");
      command.input.background = true;
      yield ++main === 1 ? response("", command) : response("done");
    },
    async function* () {
      yield response("unexpected");
    },
  );
  await run.result;
  assert.equal(host.requestState().tasks.length, 1);
  const events = await host.options.store.read("parent");
  assert.equal(events.find((e) => e.type === "tool.failed").error.code, "DELEGATION_NO_CALLS");
});

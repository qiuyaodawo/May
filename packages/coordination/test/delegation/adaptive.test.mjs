import assert from "node:assert/strict";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import { FileSharedBudget } from "../../dist/index.js";
import { DelegationAdmission } from "../../dist/delegation/subagent-admission.js";
import {
  DelegationConfigError,
  SubagentRequestLedger,
  resolveSubagentConfiguration,
} from "../../dist/delegation/index.js";
import { progress, response, runDelegation, usage } from "./delivery-fixture.mjs";

const tokenPrices = { inputUsdPerMillion: 20_000, outputUsdPerMillion: 20_000 };
const priced = { maxModelCalls: null, reservationTokens: 5, maxCostUsd: 0.3, reservationCostUsd: 0.1, tokenPrices };
const task = (id, input = id, files = []) => ({ id, agent: "worker", input, files });
const batch = (...tasks) => ({ id: "work", name: "delegate_tasks", input: { tasks } });
async function receipt(host, id = "work") {
  const history = await host.options.store.read("parent");
  return history.find((event) => event.type === "tool.completed" && event.call.id === id)?.output;
}

test("a nullable request call cap keeps explicit USD admission, actuals and persisted receipts", async (t) => {
  assert.equal(resolveSubagentConfiguration({}).maxModelCalls, 128);
  let main = 0;
  const { run, host } = await runDelegation(
    t,
    {
      ...priced,
      reserveMainCostUsd: 0.1,
      scheduling: { admission: "adaptive" },
    },
    async function* () {
      yield ++main === 1 ? response("", batch(task("first"), task("second"))) : response("verified");
    },
    async function* (input) {
      assert.deepEqual(
        input.tools.map((tool) => tool.name),
        ["submit_result"],
      );
      yield response("found");
    },
  );
  await run.result;
  const output = await receipt(host);
  assert.deepEqual(output.taskIds, ["first"]);
  assert.equal(output.rejected[0].id, "second");
  assert.match(output.rejected[0].reason, /DELEGATION_NO_COST/u);
  const { budget, tasks } = host.requestState();
  assert.equal(budget.maxModelCalls, null);
  assert.equal(budget.maxCostUsd, 0.3);
  assert.equal(budget.costComplete, true);
  assert.equal(budget.modelCalls, 3);
  assert.ok(Math.abs(budget.costUsd - 0.3) < Number.EPSILON);
  assert.equal(tasks[1].accounting.costUsd, 0.1);
  assert.deepEqual(host.listRequests()[0].budget, budget);
});

test("unknown and over-reserved USD never grant another physical attempt", async (t) => {
  const dir = await createTestDirectory(t, "coordination/unknown-cost");
  for (const [id, reportedCost] of [
    ["foreign", { currency: "EUR", amount: 0.01, source: "receipt" }],
    ["overrun", { currency: "USD", amount: 0.15, source: "receipt" }],
  ]) {
    const ledger = await SubagentRequestLedger.open(dir, id, priced);
    t.after(() => ledger.close());
    const events = (async function* () {
      yield { ...response("result"), usage: { ...usage, reportedCost } };
    })();
    await assert.rejects(Array.fromAsync(ledger.account({ modelCallId: id }, events)), /unavailable|blocked/u);
    const snapshot = await ledger.snapshot();
    assert.equal(snapshot.calls[0].status, id === "foreign" ? "unknown" : "settled");
    assert.equal((await ledger.totals()).blocked, true);
    let calls = 0;
    await assert.rejects(
      ledger.external("retry", async () => {
        calls++;
        return { usage };
      }),
      /unknown|limit reached/u,
    );
    assert.equal(calls, 0);
  }
});

test("a cost-limited compaction estimate blocks on reopen until receipt reconciliation", async (t) => {
  const dir = await createTestDirectory(t, "coordination/estimate");
  const limits = { maxModelCalls: null, tokenPrices, maxCostUsd: 1 };
  const ledger = await FileSharedBudget.open(dir, "journal", limits);
  const reservation = { totalTokens: 5, costUsd: 0.2 };
  await ledger.runExternal("compact", reservation, async () => ({}));
  await ledger.close();
  const reopened = await FileSharedBudget.open(dir, "journal", limits);
  t.after(() => reopened.close());
  assert.equal((await reopened.totals()).costComplete, false);
  await assert.rejects(reopened.reserveCall("next", reservation), /unknown cost/u);
  await reopened.reconcile("compact", usage, "confirmed by provider");
  assert.equal((await reopened.totals()).costUsd, 0.1);
  await reopened.reserveCall("next", reservation);
  await reopened.settleCall("next", { ...usage, inputTokens: 6, totalTokens: 7 });
  assert.equal((await reopened.totals()).blocked, false, "no token policy on this ledger");
});

test("a direct USD settlement with an unusable receipt blocks a racing reservation", async (t) => {
  const dir = await createTestDirectory(t, "coordination/direct-cost");
  const budget = await FileSharedBudget.open(dir, "direct", { maxModelCalls: null, tokenPrices, maxCostUsd: 1 });
  t.after(() => budget.close());
  const reservation = { totalTokens: 5, costUsd: 0.1 };
  await budget.reserveCall("paid", reservation);
  const foreign = { ...usage, reportedCost: { currency: "EUR", amount: 0.01, source: "receipt" } };
  await Promise.all([
    assert.rejects(budget.settleCall("paid", foreign), /unavailable/u),
    assert.rejects(budget.reserveCall("next", reservation), /unknown/u),
  ]);
  const { calls } = await budget.snapshot();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].status, "unknown");
});

test("physical calls and native compaction reserve the same protected USD atomically", async (t) => {
  const dir = await createTestDirectory(t, "coordination/atomic-cost");
  const ledger = await SubagentRequestLedger.open(dir, "atomic", { ...priced, reserveMainCostUsd: 0.2 });
  t.after(() => ledger.close());
  async function* complete() {
    yield response("done");
  }
  const outcomes = await Promise.allSettled([
    ledger.external("summary", async () => ({ usage }), "child"),
    Array.fromAsync(ledger.account({ modelCallId: "child-model" }, complete(), "child")),
  ]);
  assert.equal(outcomes.filter((entry) => entry.status === "fulfilled").length, 1);
  assert.equal(outcomes.find((entry) => entry.status === "rejected").reason.code, "DELIVERY_RESERVE_COST");
  await ledger.external("parent-one", async () => ({ usage }));
  await ledger.external("parent-two", async () => ({ usage }));
  assert.equal((await ledger.totals()).modelCalls, 3);
});

test("cost reservations require a finite explicit price and a matching USD limit", async (t) => {
  for (const settings of [
    { ...priced, tokenPrices: undefined },
    { ...priced, reservationCostUsd: 0 },
    { ...priced, reservationCostUsd: undefined },
    { ...priced, reservationCostUsd: 0.4 },
    { ...priced, reserveMainCostUsd: 0.3 },
    { ...priced, reserveMainCostUsd: -1 },
    { ...priced, reserveMainCalls: 1 },
  ])
    assert.throws(() => resolveSubagentConfiguration(settings), DelegationConfigError);
  const dir = await createTestDirectory(t, "coordination/price-config");
  await assert.rejects(
    SubagentRequestLedger.open(dir, "missing", { ...priced, reservationCostUsd: undefined }),
    /reservationCostUsd/u,
  );
  const ledger = await FileSharedBudget.open(dir, "large-policy", { maxModelCalls: 10_001 });
  t.after(() => ledger.close());
  await assert.rejects(ledger.reserveCall("structural", { totalTokens: 1, retainModelCalls: 10_000 }), {
    code: "SHARED_BUDGET_STORAGE_FULL",
  });
  await assert.rejects(ledger.reserveCall("invalid", { totalTokens: 1, retainCostUsd: 0.1 }), /requires maxCostUsd/u);
  await ledger.reserveCall("actual", { totalTokens: 1 });
  assert.equal((await ledger.totals()).modelCalls, 1);
});

test("status discounts queued holds for the main task and protects the delivery reserve for workers", async (t) => {
  let main = 0;
  const { run, host } = await runDelegation(
    t,
    {
      ...priced,
      background: true,
      limits: { maxConcurrent: 1 },
      maxCostUsd: 1,
      reserveMainCostUsd: 0.25,
      maxModelCalls: 10,
      reserveMainCalls: 2,
      maxTotalTokens: 100,
      reservationTokens: 10,
      reserveMainTokens: 25,
    },
    async function* () {
      main++;
      if (main === 1) {
        const start = batch(task("a"), task("b"));
        start.input.background = true;
        yield response("", start);
      } else if (main === 2) yield response("", { id: "status", name: "delegation_status", input: {} });
      else yield response("done");
    },
    async function* () {
      yield response("ok");
    },
  );
  await run.result;
  const status = await receipt(host, "status");
  assert.equal(status.queuedChildren, 2);
  assert.equal(status.holds.children, 2);
  assert.equal(status.shared.remainingCalls, 8);
  assert.equal(status.remainingCalls, 6);
  assert.equal(status.main.remainingTokens, 70);
  assert.equal(status.delegation.remainingCalls, 4);
  assert.equal(status.child.remainingTokens, 45);
  assert.ok(Math.abs(status.child.remainingCostUsd - 0.35) < Number.EPSILON);
});

test("adaptive batches report deferred work by id and do not create sessions for it", async (t) => {
  let main = 0;
  const { run, host } = await runDelegation(
    t,
    { scheduling: { admission: "adaptive" }, limits: { maxConcurrent: 1 } },
    async function* () {
      yield ++main === 1 ? response("", batch(task("x"), task("y"))) : response("done");
    },
    async function* () {
      yield response("done");
    },
  );
  await run.result;
  const output = await receipt(host);
  assert.deepEqual(output.taskIds, ["x"]);
  assert.equal(output.deferred[0].id, "y");
  assert.match(output.deferred[0].reason, /execution slots/u);
  assert.deepEqual(
    host.requestState().tasks.map((t) => t.id),
    ["request", "x"],
  );
});

test("adaptive admission with no remaining child calls reports rejection without yielding", async (t) => {
  let main = 0;
  const { run, host } = await runDelegation(
    t,
    { maxModelCalls: 2, scheduling: { admission: "adaptive" } },
    async function* () {
      yield ++main === 1 ? response("", batch(task("x"))) : response("done");
    },
    async function* () {
      yield response("unexpected");
    },
  );
  await run.result;
  const output = await receipt(host);
  assert.deepEqual(output.taskIds, []);
  assert.match(output.rejected[0].reason, /DELEGATION_NO_CALLS/u);
  assert.equal(host.requestState().tasks.length, 1);
  assert.equal(host.requestState().mainRunIds.length, 1);
});

for (const strategy of ["independent", "competing", "auto"]) {
  test(strategy + " rejects normalized duplicate work and overlapping file ownership", async (t) => {
    let main = 0;
    const { run, host } = await runDelegation(
      t,
      { scheduling: { strategy, admission: "adaptive" } },
      async function* () {
        yield ++main === 1
          ? response(
              "",
              batch(
                task("x", "read code", ["./src/a", "b"]),
                task("same", "  read \n code  ", ["b", "src\\a"]),
                task("other", "modify tests", ["b"]),
                task("independent"),
              ),
            )
          : response("done");
      },
      async function* () {
        yield response("done");
      },
    );
    await run.result;
    const output = await receipt(host);
    assert.deepEqual(output.taskIds, ["x", "independent"]);
    assert.match(output.rejected[0].reason, /Duplicate work/u);
    assert.match(output.rejected[1].reason, /Overlapping write scope/u);
  });
}

test("auto defers another batch member when observed work would crowd out delivery", async (t) => {
  let main = 0,
    child = 0;
  const { run, host } = await runDelegation(
    t,
    { maxModelCalls: 8, scheduling: { strategy: "auto" } },
    async function* () {
      main++;
      if (main === 1) yield response("", { ...batch(task("sample")), id: "initial" });
      else if (main === 2) yield response("", batch(task("one"), task("two")));
      else yield response("done");
    },
    async function* () {
      yield ++child === 1 ? response("", progress) : response("ok");
    },
  );
  await run.result;
  const output = await receipt(host);
  assert.deepEqual(output.taskIds, ["one"]);
  assert.equal(output.deferred[0].id, "two");
  assert.match(output.deferred[0].reason, /estimated capacity/u);
});

test("auto keeps an active background task's file scope and refuses another copy of its work", async (t) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let main = 0;
  const { run, host } = await runDelegation(
    t,
    { background: true, scheduling: { strategy: "auto" }, limits: { maxConcurrent: 2 } },
    async function* () {
      main++;
      if (main === 1) {
        const command = batch(task("first", "check source", ["a.txt"]));
        command.input.background = true;
        yield response("", { ...command, id: "initial" });
      } else if (main === 2) {
        await entered.promise;
        yield response("", batch(task("second", "check  source", ["./a.txt"]), task("third", "edit", ["a.txt"])));
      } else {
        release.resolve();
        yield response("done");
      }
    },
    async function* () {
      entered.resolve();
      await release.promise;
      yield response("checked");
    },
  );
  await run.result;
  const output = await receipt(host);
  assert.deepEqual(output.taskIds, []);
  assert.match(output.rejected[0].reason, /Duplicate work already assigned to first/u);
  assert.match(output.rejected[1].reason, /Overlapping write scope with first/u);
  assert.equal(host.requestState().tasks.length, 2);
});

test("queued admission rechecks the work window before opening the second Session", async (t) => {
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  let main = 0,
    children = 0;
  const { run, host } = await runDelegation(
    t,
    {
      limits: { maxConcurrent: 1, maxDurationMs: 120000 },
      reserveMainDurationMs: 60000,
    },
    async function* () {
      yield ++main === 1 ? response("", batch(task("a"), task("b"))) : response("done");
    },
    async function* () {
      children++;
      clock.mock.mockImplementation(() => now + 61000);
      yield response("ok");
    },
  );
  await run.result;
  const state = host.requestState();
  assert.equal(children, 1);
  assert.equal(state.tasks[2].limitedBy, "DELEGATION_NO_TIME");
  assert.equal(state.tasks[2].accounting, undefined);
  assert.equal(state.status, "completed");
});

test("a previous terminal event cannot release the next stage's hold while continuation commits", async () => {
  const previous = { id: "child", agent: "worker", status: "completed", turn: 0 };
  const queued = { ...previous, status: "queued", turn: 1 };
  const config = resolveSubagentConfiguration({ maxModelCalls: 5, scheduling: { admission: "adaptive" } });
  const totals = { modelCalls: 3, totalTokens: 15, costUsd: 0, blocked: false, usageComplete: true };
  const admission = new DelegationAdmission({ totals: async () => totals }, config, { remainingMs: 5000 }, () => [
    previous,
  ]);
  const guarded = admission.bind(
    {
      signal: new AbortController().signal,
      async continueDelegatedTask() {
        admission.observe([previous]);
        assert.equal(await admission.checkDispatch(queued), undefined);
      },
    },
    "request",
  );
  await guarded.continueDelegatedTask("next", "child", "verify");
  const status = admission.capacity(totals);
  assert.equal(status.holds.children, 1);
  assert.equal(status.child.canCall, false);
  assert.equal(status.main.remainingCalls, 1);
  assert.equal(admission.capacity(totals, "child").canCall, true);
  admission.observe([{ ...queued, status: "cancelled" }]);
  assert.equal(admission.capacity(totals).holds.children, 0);
});

test("a message wait protects one wakeup and its files while releasing the execution slot", async () => {
  const reader = { ...task("reader", "check conversion", ["input.js"]), turn: 0, status: "running" };
  const config = resolveSubagentConfiguration({
    scheduling: { strategy: "auto" },
    limits: { maxConcurrent: 1 },
    maxModelCalls: 5,
  });
  const totals = { modelCalls: 2, totalTokens: 10, costUsd: 0, blocked: false, usageComplete: true };
  const admission = new DelegationAdmission({ totals: async () => totals }, config, { remainingMs: 5000 }, () => [
    reader,
  ]);
  const signal = new AbortController().signal;
  const worker = admission.bind(
    {
      signal,
      async waitForMessages() {
        reader.status = "waiting";
        reader.waitForMessages = true;
      },
    },
    "reader",
  );
  await worker.waitForMessages("wait");
  admission.observe([reader]);
  assert.equal(admission.capacity(totals).holds.children, 1);
  const parent = admission.bind(
    {
      signal,
      async delegate(_command, accepted) {
        return { taskIds: accepted.map((item) => item.id) };
      },
    },
    "request",
  );
  const result = await parent.delegate("split", [task("overlap", "rewrite", ["input.js"]), task("other")]);
  assert.deepEqual(result.taskIds, ["other"]);
  assert.match(result.rejected[0].reason, /Overlapping write scope with reader/u);
  assert.equal(admission.capacity(totals).child.canCall, false);
  assert.equal(admission.capacity(totals, "reader").canCall, true);
  assert.equal(admission.claim("reader").retainModelCalls, 2);
  assert.equal(admission.capacity(totals).holds.children, 1);
});

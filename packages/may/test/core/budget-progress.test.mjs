import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryContext, May, RunBudgetMeter, RunBudgetExceededError } from "../../dist/core/index.js";
import { assistant, collect } from "./fixtures/may.mjs";

test("null step ceiling passes 16 steps without inventing headroom and preserves the explicit Run limit", async () => {
  const meter = new RunBudgetMeter({});
  meter.startModel(17);
  assert.deepEqual(meter.progress(null).remaining, {});
  assert.equal(meter.progress(null).finalizing, false);
  const capped = new RunBudgetMeter({ maxSteps: 18 });
  capped.startModel(17);
  assert.equal(capped.progress(null).remaining.steps, 1);
  assert.equal(capped.progress(null).finalizing, true);
  let calls = 0;
  const agent = new May({
    maxSteps: null,
    context: new InMemoryContext(),
    model: {
      async *stream() {
        yield {
          type: "response.completed",
          message: assistant("", [{ id: "call" + ++calls, name: "noop", input: {} }]),
        };
      },
    },
    tools: [
      {
        name: "noop",
        description: "Do nothing",
        inputSchema: { type: "object" },
        async execute() {
          return null;
        },
      },
    ],
  });
  const run = agent.run({ input: "loop", runBudget: { maxSteps: 18 } });
  const events = collect(run.events);
  await assert.rejects(run.result, { code: "RUN_BUDGET_EXCEEDED", dimension: "steps" });
  assert.equal(calls, 18);
  assert.equal((await events).at(-1).type, "run.failed");
});

test("delivery window respects tighter caps, tracks cost and leaves hard limits intact", () => {
  const meter = new RunBudgetMeter({
    maxSteps: 50,
    maxModelCalls: 20,
    maxToolCalls: 10,
    maxCostUsd: 1,
    tokenPrices: { inputUsdPerMillion: 1, outputUsdPerMillion: 1 },
  });
  meter.startModel(1);
  assert.equal(meter.progress(32).remaining.steps, 31);
  assert.equal(meter.progress(32).finalizing, false);
  meter.reserveTools(8);
  assert.equal(meter.progress(32).finalizing, true);
  assert.throws(() => meter.reserveTools(3), RunBudgetExceededError);
  meter.recordUsage({ inputTokens: 500000, outputTokens: 0, totalTokens: 500000 });
  assert.equal(meter.progress(32).remaining.costUsd, 0.5);
  assert.equal(meter.progress(32).remaining.modelCalls, 19);
  assert.throws(() => meter.startModel(51), RunBudgetExceededError);
});
test("budget progress does not invent missing usage or pricing", () => {
  const meter = new RunBudgetMeter({});
  meter.startModel(3);
  meter.recordUsage();
  const progress = meter.progress(8);
  assert.deepEqual(progress.remaining, { steps: 5 });
  assert.equal(progress.used.usageComplete, false);
  assert.equal(progress.used.costComplete, false);
  assert.equal(progress.finalizing, false);
});

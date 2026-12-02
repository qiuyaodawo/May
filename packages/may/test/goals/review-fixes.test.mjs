import assert from "node:assert/strict";
import test from "node:test";

import { GoalController, restoreGoal } from "@sortedyuan/may/goals";

function createHarness(onRun) {
  let persisted;
  const store = {
    read: async () => persisted,
    write: async (state) => {
      persisted = structuredClone(state);
    },
  };
  const controller = new GoalController();
  const agent = {
    sessionId: "sess_goal",
    isRunning: false,
    async submit(options) {
      return onRun(options);
    },
    async continue(options) {
      return onRun(options);
    },
  };
  return { controller, store, agent, persisted: () => persisted };
}

test("CORE-5: wrapModel rejects partial usage and counts standalone reasoning/item tokens via resolveUsageTotals", async () => {
  const { controller, store, agent } = createHarness(async (options) => {
    const wrapped = controller.wrapModel(
      {
        async *stream() {
          yield {
            type: "response.completed",
            message: { role: "assistant", content: [{ type: "text", text: "partial" }] },
            usage: {
              inputTokens: 10,
              outputTokens: 5,
              totalTokens: 15,
              completeness: { status: "partial", reason: "stream-truncated" },
            },
          };
        },
      },
      { includeInstructions: false },
    );
    const result = (async () => {
      const seen = [];
      for await (const event of wrapped.stream({ messages: [], tools: [] }, { signal: options.signal })) {
        seen.push(event.type);
      }
      assert.ok(seen.length >= 0);
      return { runId: "r1", steps: 1, modelCalls: 1, toolCalls: 0, message: { role: "assistant", content: [] } };
    })();
    return { id: "r1", result, cancel() {} };
  });

  await controller.attach(agent, store);
  await controller.start("enforce partial usage", { maxTotalTokens: 100 });
  await controller.wait();
  const goal = controller.getGoal();
  assert.equal(goal.status, "failed");
  assert.equal(goal.usage.usageComplete, false);
  assert.equal(goal.calls[0].status, "unknown");
  await controller.close();

  // Standalone reasoning and token items must count toward maxTotalTokens.
  const standalone = createHarness(async (options) => {
    const wrapped = controller2.wrapModel(
      {
        async *stream() {
          yield {
            type: "response.completed",
            message: { role: "assistant", content: [{ type: "text", text: "done" }] },
            usage: {
              inputTokens: 10,
              outputTokens: 10,
              reasoningTokens: 25,
              tokenRelations: { reasoning: "none" },
              items: [{ id: "tool_search", unit: "tokens", quantity: 15, includedIn: "none" }],
            },
          };
        },
      },
      { includeInstructions: false },
    );
    const result = (async () => {
      const seen = [];
      for await (const event of wrapped.stream({ messages: [], tools: [] }, { signal: options.signal })) {
        seen.push(event.type);
      }
      assert.ok(seen.length >= 0);
      return { runId: "r2", steps: 1, modelCalls: 1, toolCalls: 0, message: { role: "assistant", content: [] } };
    })();
    return { id: "r2", result, cancel() {} };
  });
  const controller2 = standalone.controller;
  await controller2.attach(standalone.agent, standalone.store);
  await controller2.start("enforce standalone tokens", { maxTotalTokens: 50 });
  await controller2.wait();
  const goal2 = controller2.getGoal();
  assert.equal(goal2.status, "budget_exhausted");
  assert.equal(goal2.usage.totalTokens, 60);
  assert.equal(goal2.usage.usageComplete, true);
  await controller2.close();
});

test("CORE-6: blank/oversized failure reasons and duplicate retry attempts stay restoreGoal-compatible", async () => {
  const { controller, store, agent, persisted } = createHarness(async (options) => {
    const wrapped = controller.wrapModel(
      {
        async *stream() {
          yield { type: "retrying", attempt: 1, delayMs: 0, error: { name: "Error", message: "retry a" } };
          yield { type: "retrying", attempt: 1, delayMs: 0, error: { name: "Error", message: "retry b" } };
          throw new Error("   \n\t  ");
        },
      },
      { includeInstructions: false },
    );
    const result = (async () => {
      const seen = [];
      for await (const event of wrapped.stream({ messages: [], tools: [] }, { signal: options.signal })) {
        seen.push(event.type);
      }
      assert.ok(seen.length >= 0);
      return { runId: "r1", steps: 1, modelCalls: 1, toolCalls: 0, message: { role: "assistant", content: [] } };
    })();
    return { id: "r1", result, cancel() {} };
  });

  await controller.attach(agent, store);
  await controller.start("survive blank error and duplicate retries");
  await controller.wait();

  const state = persisted();
  assert.equal(state.status, "failed");
  assert.equal(state.reason, "Goal execution failed");
  assert.equal(state.calls.length, 3);
  assert.equal(new Set(state.calls.map((call) => call.id)).size, 3);
  assert.doesNotThrow(() => restoreGoal(state, "sess_goal"));

  await assert.rejects(controller.pause("   "), /reason must contain 1\.\.32768 characters/u);
  const paused = await controller.pause("  explicit pause  ");
  assert.equal(paused.status, "paused");
  assert.equal(paused.reason, "explicit pause");
  assert.doesNotThrow(() => restoreGoal(persisted(), "sess_goal"));
  await controller.close();
});

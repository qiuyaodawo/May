import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryContextFactory, SnapshotContextController } from "@sortedyuan/may/context";
import { HistoryReferenceMemory } from "@sortedyuan/may/history-memory";

test("CORE-1: prepareForModel skips auto-compaction while client toolCalls are unresolved", async () => {
  let compacted = 0;
  const factory = new InMemoryContextFactory();
  const managed = factory.create({
    budget: { contextWindowTokens: 100, compactTriggerRatio: 0.2 },
    autoCompactionStrategies: [
      {
        name: "shrink",
        compact() {
          compacted += 1;
          return [{ role: "user", content: [{ type: "text", text: "compact" }] }];
        },
      },
    ],
    messages: [
      { role: "user", content: [{ type: "text", text: "x".repeat(200) }] },
      {
        role: "assistant",
        content: [],
        toolCalls: [{ id: "call_open", name: "read", input: {} }],
      },
    ],
  });

  const before = await managed.context.snapshot();
  assert.equal(compacted, 0);
  assert.equal(before.messages.length, 2);

  await managed.context.append([
    {
      role: "tool",
      toolCallId: "call_open",
      name: "read",
      content: [{ type: "text", text: "done" }],
    },
  ]);
  const after = await managed.context.snapshot();
  assert.equal(compacted, 1);
  assert.equal(after.messages.length, 1);
});

test("CORE-1: HistoryReferenceMemory suppresses reminder injection while toolCalls are unresolved", async () => {
  const memory = new HistoryReferenceMemory(true);
  const factory = memory.wrap(new InMemoryContextFactory());
  const managed = await factory.create({
    budget: { contextWindowTokens: 200, compactTriggerRatio: 0.9 },
    messages: [
      { role: "user", content: [{ type: "text", text: "x".repeat(580) }] },
      {
        role: "assistant",
        content: [],
        toolCalls: [{ id: "call_pending", name: "bash", input: {} }],
      },
    ],
  });

  const duringTool = await managed.context.snapshot();
  assert.equal(
    duringTool.messages.some(
      (message) =>
        message.role === "system" &&
        message.content.some((part) => part.type === "text" && part.text.startsWith("[Context capacity reminder]")),
    ),
    false,
  );
});

test("CORE-14: prepareForModel falls back to autoCompactionStrategies when requested strategy leaves context over budget", async () => {
  const order = [];
  const factory = new InMemoryContextFactory();
  const managed = factory.create({
    budget: { contextWindowTokens: 80, compactTriggerRatio: 0.5 },
    autoCompactionStrategies: [
      {
        name: "fallback-shrink",
        compact() {
          order.push("fallback-shrink");
          return [{ role: "user", content: [{ type: "text", text: "ok" }] }];
        },
      },
    ],
    messages: [{ role: "user", content: [{ type: "text", text: "a".repeat(300) }] }],
  });

  managed.controller.requestCompaction({
    name: "partial-requested",
    compact(snapshot) {
      order.push("partial-requested");
      return snapshot.messages.map((message) => ({
        ...message,
        content: [{ type: "text", text: "b".repeat(260) }],
      }));
    },
  });

  const results = await managed.controller.prepareForModel();
  assert.deepEqual(order, ["partial-requested", "fallback-shrink"]);
  assert.deepEqual(
    results.map((result) => result.strategy),
    ["partial-requested", "fallback-shrink"],
  );
});

test("CORE-14: compactExclusive bounds repeated outer replacement conflicts", async () => {
  let version = 0;
  const context = {
    async snapshot() {
      version += 1;
      return {
        messages: [{ role: "user", content: [{ type: "text", text: `version-${version}` }] }],
      };
    },
    async append() {},
  };
  const controller = new SnapshotContextController(context, {
    replaceMessages: () => true,
  });

  await assert.rejects(
    controller.compact({
      name: "noop-shrink",
      compact() {
        return [{ role: "user", content: [{ type: "text", text: "short" }] }];
      },
    }),
    /Context changed repeatedly during compaction/u,
  );
});

test("CORE-14: HistoryReferenceMemory counts steering delivery and generated inputs in lastWorkSeq", async () => {
  const history = [
    { sessionId: "s", seq: 1, timestamp: 1, type: "session.created" },
    {
      sessionId: "s",
      seq: 2,
      timestamp: 2,
      type: "input.submitted",
      message: { role: "user", content: [{ type: "text", text: "start" }] },
    },
    {
      sessionId: "s",
      seq: 3,
      timestamp: 3,
      type: "assistant.completed",
      runId: "r1",
      step: 1,
      message: {
        role: "assistant",
        content: [],
        toolCalls: [{ id: "c1", name: "context_notes", input: {} }],
      },
    },
  ];
  const memory = new HistoryReferenceMemory(true);
  memory.attach({
    history: async () => history,
    listRecoveries: () => [],
    recordState: async (key, value) => {
      history.push({
        sessionId: "s",
        seq: history.length + 1,
        timestamp: history.length + 1,
        type: "state.updated",
        key,
        value,
      });
    },
  });
  const notesTool = memory.tools().find((tool) => tool.name === "context_notes");
  const context = {
    runId: "r1",
    step: 1,
    toolCallId: "c1",
    idempotencyKey: "k1",
    signal: new AbortController().signal,
    report() {},
  };

  const saved = await notesTool.execute(
    notesTool.parse({
      action: "save",
      notes: { goal: "g", constraints: "c", progress: "p", nextSteps: "n" },
    }),
    context,
  );
  assert.equal(saved.coveredWorkSeq, 2);

  history.push({
    sessionId: "s",
    seq: history.length + 1,
    timestamp: history.length + 1,
    type: "input.steering.delivered",
    runId: "r1",
    step: 2,
    inputIds: ["steer_1"],
  });
  const afterSteering = await notesTool.execute(notesTool.parse({ action: "read" }), context);
  assert.equal(afterSteering.readyForReset, false);

  history.push({
    sessionId: "s",
    seq: history.length + 1,
    timestamp: history.length + 1,
    type: "input.generated",
    runId: "r1",
    step: 3,
    messages: [{ role: "user", content: [{ type: "text", text: "continue" }] }],
    reason: "follow-up",
  });
  const afterGenerated = await notesTool.execute(notesTool.parse({ action: "read" }), context);
  assert.equal(afterGenerated.readyForReset, false);
});

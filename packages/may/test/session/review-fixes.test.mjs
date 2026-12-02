import assert from "node:assert/strict";
import test from "node:test";

import { createTestDirectory } from "@sortedyuan/test-support";
import { InMemoryContext, May } from "@sortedyuan/may/core";
import {
  InMemorySessionStore,
  SESSION_EVENT_TYPES,
  Session,
  SessionHistoryReader,
  requestValueId,
} from "@sortedyuan/may/session";
import { FileSessionCatalog, InMemorySessionCatalog } from "@sortedyuan/may/session/catalog";
import {
  createSessionHistoryRetrievalTools,
  createSessionHistoryTool,
  sessionHistoryEventContent,
} from "@sortedyuan/may/session/tools";
import { SessionSteeringQueue } from "../../dist/session/steering.js";

test("CORE-2 & XCORE-1: model-facing history tools enforce strict allowlist, strip modelState, and host reader supports request events", async () => {
  for (const type of [
    "model.request.defined",
    "model.request.prepared",
    "model.attempt.started",
    "model.attempt.completed",
    "model.attempt.failed",
  ]) {
    assert.ok(SESSION_EVENT_TYPES.includes(type), `SESSION_EVENT_TYPES should include ${type}`);
  }

  const store = new InMemorySessionStore();
  const reader = new SessionHistoryReader(store);
  await store.append({
    sessionId: "s",
    seq: 1,
    timestamp: 1,
    type: "session.created",
    metadata: { secret: "meta-leak" },
  });
  await store.append({
    sessionId: "s",
    seq: 2,
    timestamp: 2,
    type: "approval.requested",
    request: {
      id: "apr_1",
      createdAt: 2,
      tool: { name: "bash", description: "run", inputSchema: { type: "object" } },
      input: { secret: "approval-leak" },
      runId: "r1",
      step: 1,
      toolCallId: "c1",
      idempotencyKey: "k1",
    },
  });
  await store.append({
    sessionId: "s",
    seq: 3,
    timestamp: 3,
    type: "tool.presentation",
    runId: "r1",
    step: 1,
    toolCallId: "c1",
    kind: "diff",
    version: 1,
    data: { secret: "presentation-leak" },
  });
  await store.append({
    sessionId: "s",
    seq: 4,
    timestamp: 4,
    type: "model.request.defined",
    id: requestValueId({ secret: "request-body-leak" }),
    value: { secret: "request-body-leak" },
  });
  await store.append({
    sessionId: "s",
    seq: 5,
    timestamp: 5,
    type: "state.updated",
    key: "host.secret",
    value: { token: "state-leak" },
  });
  await store.append({
    sessionId: "s",
    seq: 6,
    timestamp: 6,
    type: "assistant.completed",
    runId: "r1",
    step: 1,
    message: {
      role: "assistant",
      content: [{ type: "text", text: "visible-answer" }],
      modelState: { provider: "openai", opaque: "model-state-leak" },
    },
  });
  await store.append({
    sessionId: "s",
    seq: 7,
    timestamp: 7,
    type: "run.completed",
    runId: "r1",
    result: {
      runId: "r1",
      steps: 1,
      modelCalls: 1,
      toolCalls: 0,
      message: {
        role: "assistant",
        content: [{ type: "text", text: "visible-answer" }],
        modelState: { provider: "openai", opaque: "run-model-state-leak" },
      },
    },
  });

  const hostPage = await reader.query("s", { types: ["model.request.defined"] });
  assert.equal(hostPage.events.length, 1);

  const source = { queryHistory: (query) => reader.query("s", query) };
  const permissiveSource = {
    async queryHistory() {
      return { events: await store.read("s"), hasMore: false };
    },
  };
  const context = { signal: new AbortController().signal };

  const historyTool = createSessionHistoryTool({ source: permissiveSource });
  assert.throws(() => historyTool.parse({ types: ["approval.requested"] }), /not model-visible/u);
  assert.throws(() => historyTool.parse({ types: ["model.request.defined"] }), /not model-visible/u);
  assert.throws(() => historyTool.parse({ types: ["tool.presentation"] }), /not model-visible/u);

  const page = await historyTool.execute(historyTool.parse({}), context);
  const serialized = JSON.stringify(page);
  assert.doesNotMatch(
    serialized,
    /meta-leak|approval-leak|presentation-leak|request-body-leak|state-leak|model-state-leak|run-model-state-leak/u,
  );
  assert.deepEqual(
    page.events.map((entry) => entry.seq),
    [6, 7],
  );

  const [searchTool, readTool] = createSessionHistoryRetrievalTools({ source: () => source });
  for (const needle of [
    "meta-leak",
    "approval-leak",
    "presentation-leak",
    "request-body-leak",
    "state-leak",
    "model-state-leak",
  ]) {
    const found = await searchTool.execute(searchTool.parse({ query: needle }), context);
    assert.equal(found.matches.length, 0, `search should not match ${needle}`);
  }
  const visibleSearch = await searchTool.execute(searchTool.parse({ query: "visible-answer" }), context);
  assert.equal(visibleSearch.matches.length, 2);

  for (const hiddenSeq of [1, 2, 3, 4, 5]) {
    await assert.rejects(readTool.execute(readTool.parse({ seq: hiddenSeq }), context), /not found/u);
  }
  const visibleRead = await readTool.execute(readTool.parse({ seq: 6 }), context);
  assert.doesNotMatch(visibleRead.text, /model-state-leak/u);
  assert.match(visibleRead.text, /visible-answer/u);

  const redactedDirect = sessionHistoryEventContent((await store.read("s"))[1]);
  assert.equal(redactedDirect.omitted, true);
  assert.doesNotMatch(JSON.stringify(redactedDirect), /approval-leak/u);
});

test("CORE-4: SessionSteeringQueue recovers and rolls back inputId after a failed record", async () => {
  let failOnce = true;
  const recorded = [];
  const queue = new SessionSteeringQueue(async (event) => {
    if (failOnce) {
      failOnce = false;
      throw new Error("transient steering write error");
    }
    recorded.push(event);
  });

  await assert.rejects(
    queue.enqueue({ input: "first", inputId: "steer_1" }, "run_1"),
    /transient steering write error/u,
  );
  assert.equal(queue.get("steer_1"), undefined, "failed inputId must be rolled back");

  const retried = await queue.enqueue({ input: "first", inputId: "steer_1" }, "run_1");
  assert.equal(retried.inputId, "steer_1");
  assert.equal(retried.status, "pending");

  const delivered = await queue.deliver("run_1", 1, new AbortController().signal);
  assert.equal(delivered.length, 1);
  assert.equal(recorded.length, 2);
});

test("CORE-8: Session.resume and Session.fork validate requestRecording before appending to store", async () => {
  const store = new InMemorySessionStore();
  const runtimeWithoutRecording = () =>
    new May({
      context: new InMemoryContext(),
      model: {
        async *stream() {
          yield { type: "response.completed", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } };
        },
      },
    });

  await store.append({ sessionId: "interrupted", seq: 1, timestamp: 1, type: "session.created" });
  await store.append({
    sessionId: "interrupted",
    seq: 2,
    timestamp: 2,
    type: "input.submitted",
    message: { role: "user", content: [{ type: "text", text: "hi" }] },
  });
  await store.append({ sessionId: "interrupted", seq: 3, timestamp: 3, type: "run.started", runId: "r1" });

  await assert.rejects(
    Session.resume({
      id: "interrupted",
      store,
      requestRecording: "required",
      createRuntime: () => runtimeWithoutRecording(),
    }),
    /does not support complete request recording/u,
  );
  assert.equal((await store.read("interrupted")).length, 3, "resume must not append repair events before validation");

  const forkSource = new InMemorySessionStore();
  await forkSource.append({ sessionId: "src", seq: 1, timestamp: 1, type: "session.created" });
  await forkSource.append({
    sessionId: "src",
    seq: 2,
    timestamp: 2,
    type: "input.submitted",
    message: { role: "user", content: [{ type: "text", text: "hi" }] },
  });
  await forkSource.append({ sessionId: "src", seq: 3, timestamp: 3, type: "run.started", runId: "r1" });
  await forkSource.append({
    sessionId: "src",
    seq: 4,
    timestamp: 4,
    type: "assistant.completed",
    runId: "r1",
    step: 1,
    message: { role: "assistant", content: [{ type: "text", text: "done" }] },
  });
  await forkSource.append({
    sessionId: "src",
    seq: 5,
    timestamp: 5,
    type: "run.completed",
    runId: "r1",
    result: {
      runId: "r1",
      steps: 1,
      modelCalls: 1,
      toolCalls: 0,
      message: { role: "assistant", content: [{ type: "text", text: "done" }] },
    },
  });
  await forkSource.append({ sessionId: "src", seq: 6, timestamp: 6, type: "run.settled", runId: "r1" });

  await assert.rejects(
    Session.fork({
      sourceId: "src",
      id: "forked_bad",
      positionSeq: 6,
      store: forkSource,
      requestRecording: "required",
      createRuntime: () => runtimeWithoutRecording(),
    }),
    /does not support complete request recording/u,
  );
  assert.equal(
    (await forkSource.read("forked_bad")).length,
    0,
    "fork must not create orphan session before validation",
  );
});

test("CORE-8: Session.submit marks session unrecoverable if runtime.run throws synchronously after input.submitted", async () => {
  const store = new InMemorySessionStore();
  let calls = 0;
  const session = await Session.create({
    id: "sync_throw",
    store,
    requestRecording: "off",
    runtime: {
      run() {
        calls += 1;
        throw new Error("sync runtime failure");
      },
      continue() {
        throw new Error("unreachable");
      },
      appendMessages: async () => {},
    },
  });

  await assert.rejects(session.submit({ input: "hello" }), /sync runtime failure/u);
  assert.equal(calls, 1);
  await assert.rejects(session.submit({ input: "second" }), /persistence failed/u);
  assert.equal(calls, 1);
});

test("CORE-10: Session observation persistence failure settles activeRun before run.result rejects", async () => {
  const backing = new InMemorySessionStore();
  const cancelRequested = Promise.withResolvers();
  let releaseCancel;
  const cancelGate = new Promise((resolve) => {
    releaseCancel = resolve;
  });
  const store = {
    read: (id) => backing.read(id),
    inspect: (id) => backing.inspect(id),
    delete: (id) => backing.delete(id),
    async append(event) {
      if (event.type === "run.started") {
        throw new Error("event store write failed");
      }
      return backing.append(event);
    },
  };
  let runResultReject;
  let runtimeClosed = false;
  const runtime = {
    run() {
      const result = new Promise((_resolve, reject) => {
        runResultReject = reject;
      });
      return {
        id: "run_obs_fail",
        events: (async function* () {
          yield { type: "run.started", runId: "run_obs_fail", seq: 1, timestamp: 1 };
        })(),
        result,
        cancel(reason) {
          cancelRequested.resolve();
          void cancelGate.then(() => runResultReject(new Error(reason ?? "cancelled")));
        },
      };
    },
    continue() {
      throw new Error("unused");
    },
    appendMessages: async () => {},
    async close() {
      runtimeClosed = true;
    },
  };

  const session = await Session.create({ id: "obs_settle", store, runtime, requestRecording: "off" });
  const run = await session.submit({ input: "hello" });
  let resultSettled = false;
  void run.result.then(
    () => {
      resultSettled = true;
    },
    () => {
      resultSettled = true;
    },
  );
  await cancelRequested.promise;
  await Promise.resolve();
  assert.equal(resultSettled, false, "run.result must wait for completion to settle before rejecting");
  releaseCancel();
  await assert.rejects(run.result, /event store write failed/u);
  await session.closeRuntime();
  assert.equal(runtimeClosed, true);
});

test("CORE-12: Session catalogs reject invalid summaries and blank rename titles before writing", async (t) => {
  const root = await createTestDirectory(t, "may/catalog-validation");
  const catalogs = [new InMemorySessionCatalog(), new FileSessionCatalog(`${root}/catalog.json`)];

  for (const catalog of catalogs) {
    await catalog.record({
      id: "s1",
      workspace: root,
      createdAt: 1,
      lastUsedAt: 2,
      title: "Valid",
    });

    await assert.rejects(
      catalog.record({ id: "bad", workspace: root, createdAt: Number.NaN, lastUsedAt: 2 }),
      /Invalid May session summary/u,
    );
    await assert.rejects(
      catalog.record({ id: "bad2", workspace: root, createdAt: 1, lastUsedAt: 2, title: "   " }),
      /Invalid May session summary/u,
    );
    await assert.rejects(
      catalog.record({ id: "bad3", workspace: root, createdAt: 1, lastUsedAt: 2, turnCount: -1 }),
      /Invalid May session summary/u,
    );
    await assert.rejects(catalog.rename("s1", root, "   "), /non-empty string/u);

    const listed = await catalog.list(root);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, "s1");
    assert.equal(listed[0].title, "Valid");
  }
});

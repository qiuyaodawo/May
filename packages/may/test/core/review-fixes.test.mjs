import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryContext, May, RunCheckpointError, ToolRegistry, executeRecordedRequest } from "@sortedyuan/may/core";

test("CORE-1: non-abort tool recovery appends skipped results without triggering context.snapshot", async () => {
  let snapshotCalls = 0;
  let modelCalls = 0;
  const inner = new InMemoryContext();
  const context = {
    async snapshot(options) {
      snapshotCalls += 1;
      return inner.snapshot(options);
    },
    append(messages, options) {
      return inner.append(messages, options);
    },
  };
  const may = new May({
    context,
    model: {
      async *stream() {
        modelCalls += 1;
        yield {
          type: "response.completed",
          message: {
            role: "assistant",
            content: [],
            toolCalls: [{ id: "call_1", name: "echo", input: { text: "hi" } }],
          },
        };
      },
    },
    tools: [
      {
        name: "echo",
        description: "Echo text",
        inputSchema: { type: "object" },
        async execute(input) {
          return input;
        },
      },
    ],
    toolScheduler: {
      async schedule() {
        throw new Error("scheduler crashed");
      },
    },
  });

  await assert.rejects(may.run({ input: "go" }).result, /scheduler crashed/u);
  assert.equal(modelCalls, 1);
  assert.equal(snapshotCalls, 1, "recovery must not invoke context.snapshot() while tool calls are unresolved");
  const finalMessages = (await inner.snapshot()).messages;
  assert.equal(finalMessages.filter((message) => message.role === "tool" && message.toolCallId === "call_1").length, 1);
});

test("CORE-1: failing tool-result context.append marks runtime unsafeToReuse without retrying append", async () => {
  let appendCalls = 0;
  let snapshotCalls = 0;
  const inner = new InMemoryContext();
  const context = {
    async snapshot(options) {
      snapshotCalls += 1;
      return inner.snapshot(options);
    },
    async append(messages, options) {
      appendCalls += 1;
      if (messages.some((message) => message.role === "tool")) {
        throw new Error("tool append failed");
      }
      return inner.append(messages, options);
    },
  };
  const may = new May({
    context,
    model: {
      async *stream() {
        yield {
          type: "response.completed",
          message: {
            role: "assistant",
            content: [],
            toolCalls: [{ id: "call_1", name: "echo", input: {} }],
          },
        };
      },
    },
    tools: [
      {
        name: "echo",
        description: "Echo",
        inputSchema: { type: "object" },
        async execute() {
          return "ok";
        },
      },
    ],
  });

  await assert.rejects(may.run({ input: "go" }).result, (error) => {
    assert.ok(error instanceof RunCheckpointError);
    return true;
  });
  assert.equal(snapshotCalls, 1);
  assert.equal(appendCalls, 3, "only input, assistant, and single failed tool append should run");
  assert.throws(() => may.run({ input: "again" }), RunCheckpointError);
  await assert.rejects(may.appendMessages([]), RunCheckpointError);
});

test("CORE-9: cancellation tool-result context.append failure marks runtime unsafeToReuse", async () => {
  let releaseTool;
  const toolStarted = Promise.withResolvers();
  const toolGate = new Promise((resolve) => {
    releaseTool = resolve;
  });
  const inner = new InMemoryContext();
  const context = {
    snapshot: (options) => inner.snapshot(options),
    async append(messages, options) {
      if (messages.some((message) => message.role === "tool")) {
        throw new Error("cancel append failed");
      }
      return inner.append(messages, options);
    },
  };
  const may = new May({
    context,
    model: {
      async *stream() {
        yield {
          type: "response.completed",
          message: {
            role: "assistant",
            content: [],
            toolCalls: [{ id: "call_cancel", name: "waiter", input: {} }],
          },
        };
      },
    },
    tools: [
      {
        name: "waiter",
        description: "Wait for gate",
        inputSchema: { type: "object" },
        async execute(_input, executionContext) {
          toolStarted.resolve();
          await toolGate;
          executionContext.signal.throwIfAborted();
          return "done";
        },
      },
    ],
  });

  const run = may.run({ input: "start" });
  await toolStarted.promise;
  run.cancel("stop");
  releaseTool();

  await assert.rejects(run.result, /cancel append failed/u);
  assert.throws(() => may.run({ input: "after" }), RunCheckpointError);
  assert.throws(() => may.continue(), RunCheckpointError);
  await assert.rejects(may.appendMessages([]), RunCheckpointError);
});

test("CORE-15: ToolRegistry validates, tracks mutations of, and snapshots tool.usage", () => {
  assert.throws(
    () =>
      new ToolRegistry([
        {
          name: "bad",
          description: "Bad usage",
          inputSchema: { type: "object" },
          usage: "not-a-function",
          async execute() {
            return "ok";
          },
        },
      ]),
    /tool usage must be a function/u,
  );

  const mutableTool = {
    name: "metered",
    description: "Metered tool",
    inputSchema: { type: "object" },
    factor: 3,
    usage(output) {
      return { inputTokens: 0, outputTokens: Number(output) * this.factor };
    },
    async execute() {
      return 5;
    },
  };
  const registry = new ToolRegistry([mutableTool]);
  const snap = registry.snapshot();
  const snapTool = snap.require("metered");
  assert.deepEqual(snapTool.usage(4), { inputTokens: 0, outputTokens: 12 });

  mutableTool.usage = () => ({ inputTokens: 1, outputTokens: 1 });
  assert.throws(() => registry.get("metered"), /changed after it was registered/u);
  assert.deepEqual(snapTool.usage(4), { inputTokens: 0, outputTokens: 12 });
});

test("XCORE-1: executeRecordedRequest scrubs credentials and query strings on file_url and endpoint", async () => {
  const events = [];
  const record = {
    version: 1,
    adapter: "test",
    purpose: "generation",
    endpoint: "https://user:pass@api.example.com/v1/responses?api_key=topsecret#frag",
    request: {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "inspect" },
            {
              type: "file",
              file_url: "https://alice:pw@cdn.example.com/report.pdf?sig=secret123#page=2",
            },
          ],
        },
      ],
      tools: [],
    },
    body: {
      input: [
        {
          type: "input_file",
          file_url: "https://bob:pw@storage.example.com/doc.pdf?token=leak456",
          fileUrl: "https://storage.example.com/other.pdf?access=leak789",
        },
      ],
    },
  };

  const streamed = [];
  for await (const event of executeRecordedRequest(
    record,
    async (event) => {
      events.push(event);
    },
    new AbortController().signal,
    async function* () {
      yield {
        type: "response.completed",
        message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
      };
    },
  )) {
    streamed.push(event.type);
  }
  assert.deepEqual(streamed, ["response.completed"]);

  const prepared = events.find((event) => event.type === "prepared");
  assert.ok(prepared);
  const serialized = JSON.stringify(prepared.record);
  assert.doesNotMatch(serialized, /topsecret|secret123|leak456|leak789|alice:pw|bob:pw|user:pass/u);
  assert.equal(prepared.record.endpoint, "https://api.example.com/v1/responses");
  assert.ok(prepared.record.omittedPaths.includes("/endpoint"));
  assert.ok(prepared.record.omittedPaths.includes("/body/input/0/file_url"));
  assert.ok(prepared.record.omittedPaths.includes("/body/input/0/fileUrl"));
  assert.ok(prepared.record.externalResourcePaths.includes("/body/input/0/file_url"));
});

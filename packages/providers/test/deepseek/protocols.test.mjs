import assert from "node:assert/strict";
import test from "node:test";
import { parseMayConfig } from "@sortedyuan/config";
import { createBuiltinProviderModel, createModelCapabilityResolver, selectProviderModel } from "../../dist/index.js";
import { collect, sseResponse, simpleResponse } from "../anthropic/stream-fixtures.mjs";

const user = { role: "user", content: [{ type: "text", text: "Inspect" }] };
const tools = [{ name: "inspect", description: "Inspect", inputSchema: { type: "object", properties: {} } }];
const result = {
  role: "tool",
  toolCallId: "c1",
  name: "inspect",
  content: [{ type: "image", source: { type: "url", url: "https://example.org/test.png" } }],
};
function selection(adapter, options = {}, baseURL) {
  return selectProviderModel(
    parseMayConfig({
      providers: { ds: { adapter, apiKey: "test-key", ...(baseURL ? { baseURL } : {}) } },
      models: { flash: { provider: "ds", model: "deepseek-flash", options } },
    }),
  );
}
function fixture(selected, responses) {
  const requests = [],
    records = [];
  const model = createBuiltinProviderModel(selected, {
    resolver: createModelCapabilityResolver({ discoveries: [] }),
    async fetch(url, init) {
      requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      const next = responses.shift();
      assert.ok(next, "unexpected provider request");
      return next;
    },
  });
  const run = (messages, extra = {}) =>
    collect(
      model.stream(
        { messages, tools, ...extra },
        {
          signal: new AbortController().signal,
          async recordRequest(event) {
            if (event.type === "prepared") records.push(event.record);
          },
        },
      ),
    );
  return { model, requests, records, run };
}

test("DeepSeek Responses replays plaintext reasoning and native tool calls without OpenAI storage or compaction", async () => {
  const output = [
    { type: "reasoning", summary: [], content: [{ type: "reasoning_text", text: "inspect" }] },
    { type: "function_call", call_id: "c1", name: "inspect", arguments: "{}" },
  ];
  const first = sseResponse(
    [
      { data: { type: "response.reasoning_text.delta", delta: "inspect" } },
      { data: { type: "response.completed", response: { output } } },
    ],
    7,
  );
  const last = sseResponse([
    {
      data: {
        type: "response.completed",
        response: {
          output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: '{"ok":true}' }] }],
        },
      },
    },
  ]);
  const { model, run, requests, records } = fixture(
    selection("deepseek-responses", { reasoningEffort: "high", maxOutputTokens: 2048 }),
    [first, last],
  );
  assert.equal(model.contextCompactor, undefined);
  const events = await run([user]);
  assert.deepEqual(events[0], { type: "reasoning.delta", delta: "inspect" });
  const message = events.at(-1).message;
  assert.deepEqual(message.content, [{ type: "reasoning", text: "inspect" }]);
  assert.equal(message.toolCalls[0].id, "c1");
  await run([user, structuredClone(message), result], {
    responseFormat: { type: "jsonSchema", name: "answer", schema: { type: "object" } },
  });
  assert.equal(records[0].adapter, "deepseek-responses");
  const { url, body, headers } = requests[1];
  assert.equal(url, "https://api.deepseek.com/responses");
  assert.equal(headers.authorization, "Bearer test-key");
  assert.deepEqual(body.input.slice(1, 3), output);
  assert.equal(body.input[3].output[0].type, "input_image");
  assert.equal(body.text.format.type, "json_schema");
  assert.deepEqual(body.reasoning, { effort: "high" });
  assert.equal(body.max_output_tokens, 2048);
  for (const key of ["store", "include", "context_management", "previous_response_id"]) assert.ok(!(key in body));
});

test("DeepSeek Messages preserves thinking and tool_use, without requiring a token budget", async () => {
  const blocks = [
    { type: "thinking", thinking: "inspect", signature: "s" },
    { type: "tool_use", id: "c1", name: "inspect", input: {} },
  ];
  const first = sseResponse([
    { data: { type: "message_start", message: { id: "m1", content: [] } } },
    ...blocks.flatMap((content_block, index) => [
      { data: { type: "content_block_start", index, content_block } },
      { data: { type: "content_block_stop", index } },
    ]),
    { data: { type: "message_delta", delta: { stop_reason: "tool_use" } } },
    { data: { type: "message_stop" } },
  ]);
  const { run, requests, records } = fixture(
    selection("deepseek-messages", { thinking: "enabled", reasoningEffort: "low", maxTokens: 1024 }),
    [first, simpleResponse()],
  );
  const message = (await run([user])).at(-1).message;
  await run([user, structuredClone(message), result]);
  assert.equal(records[0].adapter, "deepseek-messages");
  const { url, headers, body } = requests[1];
  assert.equal(url, "https://api.deepseek.com/anthropic/v1/messages");
  assert.equal(headers["x-api-key"], "test-key");
  assert.deepEqual(body.thinking, { type: "enabled" });
  assert.deepEqual(body.output_config, { effort: "low" });
  assert.equal(body.max_tokens, 1024);
  assert.deepEqual(body.messages[1].content, blocks);
  assert.equal(body.messages[2].content[0].content[0].type, "image");
  assert.ok(!("cache_control" in body));
});

test("DeepSeek Chat supports JSON objects, image tool results and reasoning from non-tool turns", async () => {
  const response = sseResponse([
    { data: { choices: [{ index: 0, delta: { content: '{"ok":true}' }, finish_reason: "stop" }] } },
  ]);
  const { run, requests } = fixture(
    selection("deepseek-chat", { responseFormat: { type: "json" } }, "https://relay.example/v1/"),
    [response],
  );
  await run([
    user,
    {
      role: "assistant",
      content: [
        { type: "reasoning", text: "first" },
        { type: "text", text: "answer" },
      ],
    },
    user,
    {
      role: "assistant",
      content: [{ type: "reasoning", text: "second" }],
      toolCalls: [{ id: "c1", name: "inspect", input: {} }],
    },
    result,
  ]);
  const { url, body } = requests[0];
  assert.equal(url, "https://relay.example/v1/chat/completions");
  assert.deepEqual(body.response_format, { type: "json_object" });
  assert.equal(body.messages[1].reasoning_content, "first");
  assert.equal(body.messages[3].reasoning_content, "second");
  assert.equal(body.messages[4].content[0].type, "image_url");
  await assert.rejects(
    run([user], { responseFormat: { type: "jsonSchema", name: "answer", schema: { type: "object" } } }),
  );
  assert.equal(requests.length, 1);
});

test("DeepSeek bindings share catalog limits and support relay base URLs", async () => {
  const resolver = createModelCapabilityResolver({ discoveries: [] });
  for (const adapter of ["deepseek-chat", "deepseek-messages", "deepseek-responses"]) {
    const selected = selection(adapter, {}, "https://relay.example/custom/");
    const caps = await resolver.resolve(selected);
    assert.equal(caps.fields.contextWindowTokens.value, 1048576);
    assert.equal(caps.reasoningEffort.defaultEffort, "high");
    assert.equal(caps.fields.contextCompaction.status, "unsupported");
    assert.throws(() => selection(adapter, { webSearch: false }));
    if (adapter === "deepseek-chat") continue;
    const messages = adapter === "deepseek-messages";
    const { run, requests } = fixture(selected, [
      messages
        ? simpleResponse()
        : sseResponse([
            {
              data: {
                type: "response.completed",
                response: {
                  output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
                },
              },
            },
          ]),
    ]);
    await run([user]);
    assert.equal(requests[0].url, "https://relay.example/custom/" + (messages ? "v1/messages" : "responses"));
  }
});

test("Responses discovery keeps the thinking toggle alongside active effort levels", async () => {
  const selected = selection("deepseek-responses", { reasoningEffort: "none" });
  const requests = [];
  const model = createBuiltinProviderModel(selected, {
    async fetch(url, init) {
      requests.push(url);
      if (!init.body)
        return Response.json({
          data: [{ id: "deepseek-flash", effort: { supported_levels: ["low", "high", "max"], default_level: "high" } }],
        });
      assert.deepEqual(JSON.parse(init.body).reasoning, { effort: "none" });
      return sseResponse([
        {
          data: {
            type: "response.completed",
            response: {
              output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
            },
          },
        },
      ]);
    },
  });
  await collect(model.stream({ messages: [user], tools: [] }, { signal: new AbortController().signal }));
  assert.deepEqual(requests, [
    "https://api.deepseek.com/models?client_version=may",
    "https://api.deepseek.com/responses",
  ]);
});

test("inherited DeepSeek adapters reject settings that would be ignored", () => {
  for (const options of [
    { store: true },
    { serverCompactThreshold: 1000 },
    { reasoningSummary: "auto" },
    { maxTokens: 1024 },
  ]) {
    assert.throws(() => selection("deepseek-responses", options));
  }
  assert.throws(() => selection("deepseek-messages", { thinking: { type: "enabled", budgetTokens: 1024 } }));
  assert.throws(() => selection("deepseek-messages", { promptCaching: { ttl: "5m" } }));
});

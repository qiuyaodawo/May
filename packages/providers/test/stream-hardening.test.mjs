import assert from "node:assert/strict";
import test from "node:test";
import { RetryingModel } from "../dist/index.js";
import { toAnthropicRequestParts } from "../dist/internal/messages/convert.js";
import { streamAnthropicResponse } from "../dist/internal/messages/stream.js";
import { convertGeminiUsage, GeminiModel, GeminiProtocolError } from "../dist/gemini/index.js";
import { parseCompletedOpenAIResponse, parseUsage } from "../dist/internal/responses/stream.js";
import { streamOpenAICompatibleResponse } from "../dist/openai-compatible/stream.js";

function sseResponse(frames) {
  const text = frames.map((frame) => `data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`).join("");
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
}

async function collect(iterable) {
  const items = [];
  for await (const item of iterable) items.push(item);
  return items;
}

test("PROV-3: OpenAI-compatible stream ignores null/empty tool call deltas, null web_search, null usage, and empty finish_reason", async () => {
  const response = sseResponse([
    {
      id: "chatcmpl_1",
      web_search: null,
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "lookup", arguments: null } }],
          },
          finish_reason: null,
        },
      ],
    },
    {
      id: "chatcmpl_1",
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [{ index: 0, id: "", function: { name: null, arguments: '{"x":1}' } }],
          },
          finish_reason: "tool_calls",
        },
      ],
    },
    {
      id: "chatcmpl_1",
      choices: [{ index: 0, delta: {}, finish_reason: "" }],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 4,
        total_tokens: 14,
        prompt_tokens_details: { cached_tokens: null, audio_tokens: null },
        completion_tokens_details: { reasoning_tokens: null, audio_tokens: null },
      },
    },
    "[DONE]",
  ]);

  const events = await collect(
    streamOpenAICompatibleResponse(response, {
      signal: new AbortController().signal,
      providerName: "Compat",
      zhipu: true,
      requireDone: true,
      protocolError: (message, options) => new Error(message, options),
      finishReasonError: (reason) => new Error(`finish:${reason}`),
    }),
  );

  const completed = events.find((event) => event.type === "response.completed");
  assert.ok(completed);
  assert.deepEqual(completed.message.toolCalls, [
    { id: "call_1", name: "lookup", input: { x: 1 }, rawInput: '{"x":1}' },
  ]);
  assert.deepEqual(completed.usage, { inputTokens: 10, outputTokens: 4, totalTokens: 14 });
});

test("PROV-4: Anthropic stream tolerates null usage counts, omitted thinking signature on start, and emits initial block text", async () => {
  const response = sseResponse([
    {
      type: "message_start",
      message: {
        id: "msg_null_usage",
        usage: { input_tokens: 10, output_tokens: 0, cache_read_input_tokens: null, cache_creation_input_tokens: null },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "thinking", thinking: "Initial thought." },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "sig_1" },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "content_block_start",
      index: 1,
      content_block: { type: "text", text: "Hello " },
    },
    {
      type: "content_block_delta",
      index: 1,
      delta: { type: "text_delta", text: "world" },
    },
    { type: "content_block_stop", index: 1 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { input_tokens: null, cache_read_input_tokens: null, cache_creation_input_tokens: null, output_tokens: 5 },
    },
    { type: "message_stop" },
  ]);

  const events = await collect(streamAnthropicResponse(response, new AbortController().signal));
  assert.deepEqual(
    events.filter((event) => event.type !== "response.completed"),
    [
      { type: "reasoning.delta", delta: "Initial thought." },
      { type: "text.delta", delta: "Hello " },
      { type: "text.delta", delta: "world" },
    ],
  );
  const completed = events.at(-1);
  assert.equal(completed.type, "response.completed");
  assert.deepEqual(completed.usage, { inputTokens: 10, outputTokens: 5, totalTokens: 15 });
  assert.equal(completed.message.modelState.data.content[0].signature, "sig_1");
});

test("PROV-5: RetryingModel does not retry after yielding server_tool.updated", async () => {
  let attempts = 0;
  const model = new RetryingModel(
    {
      async *stream() {
        attempts += 1;
        yield {
          type: "server_tool.updated",
          call: { id: "srv_1", kind: "web_search", name: "web_search", status: "pending" },
        };
        throw Object.assign(new Error("overloaded"), { providerType: "overloaded_error" });
      },
    },
    { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, jitterRatio: 0 },
  );

  await assert.rejects(
    collect(model.stream({ messages: [], tools: [] }, { signal: new AbortController().signal })),
    /overloaded/,
  );
  assert.equal(attempts, 1, "must not retry once server_tool.updated has been emitted");
});

test("PROV-11: Anthropic message conversion merges parallel tool_result and adjacent user turns and skips empty fallback assistant turns", () => {
  const parts = toAnthropicRequestParts([
    { role: "user", content: [{ type: "text", text: "run two tools" }] },
    {
      role: "assistant",
      content: [],
      toolCalls: [
        { id: "toolu_1", name: "a", input: { n: 1 } },
        { id: "toolu_2", name: "b", input: { n: 2 } },
      ],
    },
    { role: "tool", toolCallId: "toolu_1", name: "a", content: [{ type: "text", text: "r1" }] },
    { role: "tool", toolCallId: "toolu_2", name: "b", content: [{ type: "text", text: "r2" }] },
    { role: "user", content: [{ type: "text", text: "steer" }] },
    { role: "assistant", content: [{ type: "reasoning", text: "cross-provider hidden thought only" }] },
    { role: "user", content: [{ type: "text", text: "follow-up" }] },
  ]);

  assert.equal(parts.messages.length, 3);
  assert.equal(parts.messages[0].role, "user");
  assert.equal(parts.messages[1].role, "assistant");
  assert.equal(parts.messages[2].role, "user");
  assert.deepEqual(parts.messages[2].content, [
    { type: "tool_result", tool_use_id: "toolu_1", content: "r1" },
    { type: "tool_result", tool_use_id: "toolu_2", content: "r2" },
    { type: "text", text: "steer" },
    { type: "text", text: "follow-up" },
  ]);
});

test("PROV-12: OpenAI Responses handles null optional fields & failed search without action; Gemini wraps invalid JSON and deduplicates/remaps grounding", async () => {
  const parsed = parseCompletedOpenAIResponse({
    output: [
      { type: "web_search_call", id: "ws_fail", status: "failed", action: null },
      { type: "reasoning", summary: null },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok", annotations: null }] },
    ],
    usage: {
      input_tokens: 5,
      output_tokens: 2,
      total_tokens: 7,
      input_tokens_details: { cached_tokens: null },
      output_tokens_details: { reasoning_tokens: null },
    },
  });
  assert.equal(parsed.message.serverToolCalls[0].status, "failed");
  assert.deepEqual(parseUsage({ input_tokens: 1, output_tokens: null }), {
    inputTokens: 1,
    completeness: { status: "partial", reason: "provider-token-components-missing" },
  });

  assert.equal(
    convertGeminiUsage({ promptTokenCount: 5, candidatesTokenCount: 2, thoughtsTokenCount: null }).outputTokens,
    2,
  );

  const badJsonModel = new GeminiModel({
    apiKey: "test-key",
    model: "gemini-test",
    fetch: async () => sseResponse(["{not-valid-json"]),
  });
  await assert.rejects(
    collect(
      badJsonModel.stream(
        { messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools: [] },
        { signal: new AbortController().signal },
      ),
    ),
    GeminiProtocolError,
  );

  const groundingModel = new GeminiModel({
    apiKey: "test-key",
    model: "gemini-test",
    webSearch: {},
    fetch: async () =>
      sseResponse([
        {
          responseId: "resp_g",
          candidates: [
            {
              index: 0,
              content: { parts: [{ text: "Alpha Beta" }] },
              groundingMetadata: {
                webSearchQueries: ["q1"],
                groundingChunks: [{ web: { uri: "https://a.example", title: "A" } }],
                groundingSupports: [{ segment: { startIndex: 0, endIndex: 5 }, groundingChunkIndices: [0] }],
              },
            },
          ],
        },
        {
          responseId: "resp_g",
          candidates: [
            {
              index: 0,
              finishReason: "STOP",
              groundingMetadata: {
                webSearchQueries: ["q1", "q2"],
                groundingChunks: [{ web: { uri: "https://b.example", title: "B" } }],
                groundingSupports: [{ segment: { startIndex: 6, endIndex: 10 }, groundingChunkIndices: [0] }],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, totalTokenCount: 14 },
        },
      ]),
  });
  const events = await collect(
    groundingModel.stream(
      { messages: [{ role: "user", content: [{ type: "text", text: "search" }] }], tools: [] },
      { signal: new AbortController().signal },
    ),
  );
  const completed = events.find((event) => event.type === "response.completed");
  assert.ok(completed);
  assert.deepEqual(completed.usage.items, [{ id: "web-search", quantity: 2, unit: "requests", includedIn: "none" }]);
  assert.deepEqual(
    completed.message.content[0].citations.map((citation) => [citation.url, citation.citedText]),
    [
      ["https://a.example", "Alpha"],
      ["https://b.example", "Beta"],
    ],
  );
});

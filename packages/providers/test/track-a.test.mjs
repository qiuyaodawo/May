import assert from "node:assert/strict";
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import test from "node:test";
import { AgentApplication } from "@sortedyuan/may";
import { InMemoryContextFactory } from "@sortedyuan/may/context";
import { createContextCheckpointPlugin } from "@sortedyuan/may/context/checkpoint";
import { May, userMessage } from "@sortedyuan/may/core";
import {
  createSecretObfuscatorPlugin,
  createToolInputRepairPlugin,
  createToolLoopGuardPlugin,
} from "@sortedyuan/may/plugin/built-ins";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { FileSessionStore } from "@sortedyuan/may/session/file-store";
import {
  AnthropicModel,
  compileCachePolicy,
  createBuiltinProviderModel,
  createModelCapabilityResolver,
  lookupModelCatalogEntry,
  OpenAIChatCompletionsModel,
  OpenAIResponsesModel,
  resolveModelPricing,
  withModelFallback,
  withModelRetry,
} from "@sortedyuan/providers";
import { createTestDirectory, trackServer } from "@sortedyuan/test-support";

async function startService(t, handle) {
  const server = createServer(handle);
  trackServer(t, server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

function complete(response) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({
      choices: [{ index: 0, delta: { content: "complete" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 },
    })}\n\ndata: [DONE]\n\n`,
  );
}

function toolCall(response, name, argumentsText) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              { index: 0, id: crypto.randomUUID(), type: "function", function: { name, arguments: argumentsText } },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    })}\n\ndata: [DONE]\n\n`,
  );
}

function reject(response, status, code, message) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: { code, message } }));
}

test("loopback omits authentication and failover honors primary cooldown", async (t) => {
  let primaryCalls = 0;
  let backupCalls = 0;
  const primaryURL = await startService(t, (request, response) => {
    primaryCalls++;
    assert.equal(request.headers.authorization, undefined);
    reject(response, 429, "rate_limit_error", "slow down");
  });
  const backupURL = await startService(t, (request, response) => {
    backupCalls++;
    assert.equal(request.headers.authorization, undefined);
    complete(response);
  });
  const primary = new OpenAIChatCompletionsModel({ model: "local", apiKey: "", baseURL: primaryURL });
  const backup = new OpenAIChatCompletionsModel({ model: "local", apiKey: "", baseURL: backupURL });
  const model = withModelFallback(primary, [backup], { cooldownMs: 10_000 });
  assert.throws(() => new OpenAIChatCompletionsModel({ model: "remote", apiKey: "" }), /apiKey must not be empty/u);
  const may = new May({ model, context: new InMemoryContextFactory().create({}).context });
  assert.equal((await may.run({ input: "One" }).result).message.content[0].text, "complete");
  assert.equal((await may.run({ input: "Two" }).result).message.content[0].text, "complete");
  assert.deepEqual([primaryCalls, backupCalls], [1, 2]);
});

test("HTTP context overflow shrinks the actual outgoing conversation, retains latest user input and resumes", async (t) => {
  const lengths = [];
  const url = await startService(t, (request, response) => {
    void json(request)
      .then(({ messages }) => {
        const length = JSON.stringify(messages).length;
        lengths.push(length);
        assert.equal(messages.at(-1).content, "Current question");
        if (length > 1_200) reject(response, 400, "context_length_exceeded", "maximum context length exceeded");
        else complete(response);
      })
      .catch((error) => response.destroy(error));
  });
  const { context, controller } = new InMemoryContextFactory().create({
    emergencyOverflowRecovery: true,
    messages: [userMessage("Old context " + "x".repeat(6_000))],
  });
  const model = new OpenAIChatCompletionsModel({ model: "local", apiKey: "", baseURL: url });
  const may = new May({ context, model, recoverContextOverflow: controller.recoverOverflow.bind(controller) });
  const result = await may.run({ input: "Current question" }).result;
  assert.equal(result.message.content[0].text, "complete");
  assert.equal(lengths.length, 2);
  assert.ok(lengths[0] > 6_000 && lengths[1] < 1_200);
  assert.equal(result.modelCalls, 1);
});

test("a rate-limited HTTP request consumes the API retry budget, then receives its response", async (t) => {
  let calls = 0;
  const url = await startService(t, (_request, response) => {
    if (++calls === 1) reject(response, 429, "rate_limit_error", "slow down");
    else complete(response);
  });
  const model = withModelRetry(new OpenAIChatCompletionsModel({ model: "local", apiKey: "", baseURL: url }), {
    maxAttempts: 2,
    baseDelayMs: 0,
  });
  const may = new May({ model, context: new InMemoryContextFactory().create({}).context });
  assert.equal((await may.run({ input: "Retry" }).result).message.content[0].text, "complete");
  assert.equal(calls, 2);
});

test("a DNS outage preserves both API attempts for real HTTP failures and recovery", async (t) => {
  let networkFailure;
  const invalidDnsLabel = "x".repeat(64);
  await assert.rejects(lookup(`${invalidDnsLabel}.invalid`), (error) => {
    assert.match(error.code, /^(?:ENOTFOUND|EAI_AGAIN)$/u);
    networkFailure = error;
    return true;
  });
  let calls = 0;
  const url = await startService(t, (_request, response) => {
    if (++calls === 1) reject(response, 429, "rate_limit_error", "slow down");
    else complete(response);
  });
  const adapter = new OpenAIChatCompletionsModel({ model: "local", baseURL: url });
  let attempts = 0;
  const model = withModelRetry(
    {
      async *stream(request, options) {
        if (++attempts === 1) throw networkFailure;
        yield* adapter.stream(request, options);
      },
    },
    { maxAttempts: 2, baseDelayMs: 0, maxNetworkOutageMs: 10_000, networkRetryMaxDelayMs: 5 },
  );
  const may = new May({ model, context: new InMemoryContextFactory().create({}).context });
  assert.equal((await may.run({ input: "Retry" }).result).message.content[0].text, "complete");
  assert.equal(attempts, 3);
  assert.equal(calls, 2);
});

test("provider-native context compaction retries an HTTP 503", async (t) => {
  let calls = 0;
  const baseURL = await startService(t, (request, response) => {
    assert.equal(request.url, "/responses/compact");
    if (++calls === 1) {
      reject(response, 503, "service_unavailable", "try again");
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        object: "response.compaction",
        output: [{ type: "compaction", id: "cmp_local", encrypted_content: "opaque" }],
        usage: { input_tokens: 500, output_tokens: 12, total_tokens: 512 },
      }),
    );
  });
  const model = withModelRetry(new OpenAIResponsesModel({ model: "local", apiKey: "loopback", baseURL }), {
    maxAttempts: 2,
    baseDelayMs: 0,
  });
  const result = await model.contextCompactor.compact({ messages: [userMessage("Summarize this")] }, {});
  assert.equal(result.effectiveTokens, 12);
  assert.equal(calls, 2);
});

test("catalog supplies limits and pricing and cache policy respects the provider dialect", async () => {
  const selection = {
    profile: "local",
    provider: "openai",
    adapter: "openai-chat-completions",
    model: "gpt-5.4-mini",
    providerConfig: { baseURL: "http://localhost:11434" },
    options: {},
    limits: { maxOutputTokens: 2_048 },
  };
  assert.equal(lookupModelCatalogEntry("deepseek", "deepseek-v4-flash").modelId, "deepseek-flash");
  const resolver = createModelCapabilityResolver({ discoveries: [] });
  const model = createBuiltinProviderModel(selection, { resolver });
  assert.deepEqual(model.limits, { contextWindowTokens: 400_000, maxOutputTokens: 2_048 });
  assert.deepEqual(model.tokenPrices, resolveModelPricing("openai", "gpt-5.4-mini"));
  const configuredPrices = { inputUsdPerMillion: 2, outputUsdPerMillion: 7 };
  const configured = createBuiltinProviderModel(
    { ...selection, options: { tokenPrices: configuredPrices } },
    { resolver },
  );
  assert.deepEqual(configured.tokenPrices, configuredPrices);
  const capabilities = await resolver.resolve(selection, { fields: ["contextWindowTokens"] });
  assert.deepEqual(capabilities.fields.contextWindowTokens, { status: "known", source: "builtin", value: 400_000 });
  const flags = { hasTools: true, hasSystem: true, hasConversation: true };
  assert.deepEqual(compileCachePolicy({ adapter: "anthropic-messages", policy: "auto", ...flags }), [
    "last-tool",
    "system",
    "conversation",
  ]);
  assert.deepEqual(compileCachePolicy({ adapter: "anthropic-messages", policy: "off", ...flags }), []);
  assert.deepEqual(compileCachePolicy({ adapter: "openai-responses", policy: "auto", ...flags }), []);
});

test("Anthropic cachePolicy controls the actual request and preserves legacy placement", async (t) => {
  const requests = [];
  const baseURL = await startService(t, (request, response) => {
    void json(request)
      .then((body) => {
        requests.push(body);
        reject(response, 400, "invalid_request", "terminal response for wire verification");
      })
      .catch((error) => response.destroy(error));
  });
  const request = {
    messages: [{ role: "system", content: [{ type: "text", text: "Instructions" }] }, userMessage("Question")],
    tools: [{ name: "read", description: "Read data", inputSchema: { type: "object" } }],
  };
  const options = { signal: new AbortController().signal };
  for (const cacheOptions of [
    { cachePolicy: "auto" },
    { cachePolicy: "off", promptCaching: { ttl: "1h" } },
    { promptCaching: { ttl: "1h" } },
  ]) {
    const model = new AnthropicModel({ model: "local", apiKey: "loopback", baseURL, ...cacheOptions });
    await assert.rejects(model.stream(request, options)[Symbol.asyncIterator]().next(), { status: 400 });
  }
  const automatic = requests[0];
  assert.deepEqual(automatic.cache_control, { type: "ephemeral", ttl: "5m" });
  assert.deepEqual(automatic.tools.at(-1).cache_control, automatic.cache_control);
  assert.deepEqual(automatic.system.at(-1).cache_control, automatic.cache_control);
  assert.equal(requests[1].cache_control, undefined);
  assert.equal(requests[1].system, "Instructions");
  assert.deepEqual(requests[2].cache_control, { type: "ephemeral", ttl: "1h" });
  assert.equal(requests[2].tools.at(-1).cache_control, undefined);
});

test("tool plugins restore secrets locally, repair aliased inputs, and stop repeated calls", async (t) => {
  const secret = "registered_private_value_4872";
  const patterned = "wire-private-1234";
  const received = [];
  const executed = [];
  const url = await startService(t, (request, response) => {
    void json(request)
      .then((wire) => {
        received.push(wire.messages);
        const text = JSON.stringify(wire.messages);
        assert.doesNotMatch(text, new RegExp(`${secret}|${patterned}`, "u"));
        const first = wire.messages.find((message) => message.role === "user").content;
        const [placeholder] = first.match(/__MAY_SECRET_\d+__/u);
        assert.notEqual(placeholder, "__MAY_SECRET_1__");
        if (received.length <= 5) {
          toolCall(
            response,
            "old_read",
            JSON.stringify({ value: "42", token: placeholder, page: received.length, ignored: true }),
          );
        } else complete(response);
      })
      .catch((error) => response.destroy(error));
  });
  const store = new InMemorySessionStore();
  const app = await AgentApplication.open({
    session: { store },
    runtime: {
      model: new OpenAIChatCompletionsModel({ model: "local", apiKey: "", baseURL: url }),
      tools: [
        {
          name: "read_data",
          description: "Read registered data",
          workspaceEffect: "read",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["value", "token", "page"],
            properties: { value: { type: "integer" }, token: { type: "string" }, page: { type: "number" } },
          },
          async execute(input) {
            executed.push(input);
            return { token: input.token, detail: patterned };
          },
        },
      ],
    },
    permissions: { permissionPolicy: () => "allow" },
    plugins: {
      items: [
        createSecretObfuscatorPlugin({ secrets: [secret], patterns: [/wire-private-\d+/u] }),
        createToolInputRepairPlugin({ aliases: { old_read: "read_data" } }),
        createToolLoopGuardPlugin({ ignorePagination: true }),
      ],
    },
  });
  t.after(() => app.close());
  const run = await app.submit({ input: `Use ${secret}. Literal text: __MAY_SECRET_1__.` });
  assert.equal((await run.result).message.content[0].text, "complete");
  assert.equal(executed.length, 4);
  assert.deepEqual(executed[0], { value: 42, token: secret, page: 1 });
  assert.match(JSON.stringify(received[1]), /<tool-repair>/u);
  assert.match(JSON.stringify(received[3]), /Repeated calls/u);
  assert.match(JSON.stringify(received[5]), /TOOL_HOOK_DENIED/u);
});

test("checkpoint and rewind replace the actual outbound exploration while preserving durable session history", async (t) => {
  const exploratoryText = "A long body of investigation evidence";
  const report = "Both candidate files were examined and the branch condition explains the failure.";
  const received = [];
  const url = await startService(t, (request, response) => {
    void json(request)
      .then(({ messages }) => {
        received.push(messages);
        switch (received.length) {
          case 1:
            toolCall(
              response,
              "context_checkpoint",
              JSON.stringify({ name: "before-search", goal: "Explain failure" }),
            );
            break;
          case 2:
            toolCall(response, "read_evidence", "{}");
            break;
          case 3:
            toolCall(response, "context_rewind", JSON.stringify({ name: "before-search", report }));
            break;
          default:
            complete(response);
        }
      })
      .catch((error) => response.destroy(error));
  });
  const app = await AgentApplication.open({
    session: { store: new InMemorySessionStore() },
    runtime: {
      model: new OpenAIChatCompletionsModel({ model: "local", baseURL: url }),
      tools: [
        {
          name: "read_evidence",
          description: "Read evidence for the test",
          inputSchema: { type: "object" },
          async execute() {
            return exploratoryText;
          },
        },
      ],
    },
    permissions: { permissionPolicy: () => "allow" },
    plugins: { items: [createContextCheckpointPlugin()] },
  });
  t.after(() => app.close());
  const submission = await app.submit({ input: "Investigate" });
  await submission.result;
  assert.match(JSON.stringify(received[2]), /investigation evidence/u);
  assert.doesNotMatch(JSON.stringify(received.at(-1)), /investigation evidence/u);
  assert.match(JSON.stringify(received.at(-1)), /branch condition explains the failure/u);
  const history = await app.history();
  assert.ok(history.some((event) => event.type === "tool.completed" && event.output === exploratoryText));
  assert.ok(history.some((event) => event.type === "context.compacted" && event.strategy === "context-rewind"));
});

test("denial feedback reaches the actual model request and persists in the session file", async (t) => {
  const feedback = "Inspect the contents before requesting a write.";
  const wireMessages = [];
  const url = await startService(t, (request, response) => {
    void json(request)
      .then(({ messages }) => {
        wireMessages.push(messages);
        if (wireMessages.length === 1) toolCall(response, "write_data", "{}");
        else complete(response);
      })
      .catch((error) => response.destroy(error));
  });
  const home = await createTestDirectory(t, "permission-feedback");
  const store = new FileSessionStore(join(home, "sessions"));
  const app = await AgentApplication.open({
    session: { store },
    runtime: {
      model: new OpenAIChatCompletionsModel({ model: "local", baseURL: url }),
      tools: [
        {
          name: "write_data",
          description: "Request writing data to a file",
          inputSchema: { type: "object" },
          workspaceEffect: "write",
          async execute() {
            assert.fail("The denied tool must not run");
          },
        },
      ],
    },
    permissions: { permissionPolicy: () => "ask" },
  });
  t.after(() => app.close());
  const submission = await app.submit({ input: "Write data" });
  for await (const event of app.events) {
    if (event.type !== "permission.event" || event.event.type !== "approval.requested") continue;
    assert.equal(event.event.request.tool.workspaceEffect, "write");
    assert.equal(await app.resolveApproval(event.event.request.id, "deny", { feedback }), true);
    break;
  }
  await submission.result;
  const tool = wireMessages[1].find((message) => message.role === "tool");
  assert.equal(JSON.parse(tool.content).feedback, feedback);
  const reopened = new FileSessionStore(join(home, "sessions"));
  const persisted = await reopened.read(app.sessionId);
  assert.equal(persisted.find((event) => event.type === "approval.resolved").feedback, feedback);
});

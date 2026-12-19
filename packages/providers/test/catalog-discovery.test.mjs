import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryContext, May } from "@sortedyuan/may/core";
import { startService, selection as localSelection } from "./model-capability-fixture.mjs";
import { createBuiltinProviderModel, createModelCapabilityResolver, validateModelRequest } from "../dist/index.js";

function select(model, adapter = "openai-responses", path = "v1", apiKey = "test") {
  return {
    provider: adapter,
    profile: model,
    adapter,
    model,
    providerConfig: { adapter, baseURL: "https://gateway.test/team/" + path, apiKey },
    options: {},
  };
}
const gemini = select("google/models/gemini", "google-gemini", "v1beta");
const catalog = "https://gateway.test/team/v1/models?client_version=may";

test("OpenRouter efforts, defaults and exact IDs share a directory but never credentials", async () => {
  let calls = 0;
  const resolver = createModelCapabilityResolver({
    async fetch(url, init) {
      assert.equal(url, catalog);
      assert.equal(init.redirect, "error");
      calls++;
      return Response.json({
        data: [
          { id: "openai/a", reasoning: { supported_efforts: ["max", "low", "max"], default_effort: "low" } },
          { id: "b", reasoning: { supported_efforts: ["high"], default_effort: "other" } },
          { id: "c", supported_parameters: ["reasoning"], reasoning: { default_enabled: true } },
        ],
      });
    },
  });
  const first = select("openai/a");
  const [a, b] = await Promise.all([resolver.resolve(first), resolver.resolve(select("b", "openai-chat-completions"))]);
  assert.deepEqual(a.reasoningEffort, {
    source: "provider",
    status: "known",
    efforts: ["max", "low"],
    defaultEffort: "low",
  });
  assert.deepEqual(b.reasoningEffort, { source: "provider", status: "known", efforts: ["high"] });
  for (const id of ["a", "c", "gpt-5.6"])
    assert.equal((await resolver.resolve(select(id))).reasoningEffort.status, "unknown");
  assert.equal(calls, 1);
  await resolver.resolve(first, { refresh: true });
  await resolver.resolve(select("b"));
  assert.equal(calls, 2);
  resolver.invalidate(first);
  await resolver.resolve(select("b"));
  await resolver.resolve(select("b", "openai-responses", "v1", "other"));
  assert.equal(calls, 4);
});

test("Gemini uses the same-origin bearer catalog after missing levels and shares it with Responses", async () => {
  for (const status of [200, 404, 405]) {
    const calls = [];
    const resolver = createModelCapabilityResolver({
      async fetch(url, init) {
        calls.push([url, init.headers]);
        if (url !== catalog)
          return status === 200
            ? Response.json({ name: "models/google/models/gemini" })
            : new Response(null, { status });
        return Response.json({ data: [{ id: gemini.model, reasoning_levels: ["minimal", "high"] }] });
      },
    });
    const caps = await resolver.resolve(gemini);
    assert.deepEqual(caps.reasoningEffort.efforts, ["minimal", "high"]);
    await resolver.resolve(select(gemini.model));
    assert.deepEqual(calls, [
      ["https://gateway.test/team/v1beta/models/google%2Fmodels%2Fgemini", { "x-goog-api-key": "test" }],
      [catalog, { Authorization: "Bearer test" }],
    ]);
  }
});

test("native fields survive a Messages fallback, including a failed fallback retry", async () => {
  const calls = [];
  const resolver = createModelCapabilityResolver({
    async fetch(url, init) {
      calls.push([url, init.headers]);
      if (url !== catalog)
        return Response.json({
          data: [{ id: "claude", capabilities: { server_tools: { web_search: { supported: true } } } }],
        });
      if (calls.length === 2) return new Response(null, { status: 503 });
      return Response.json({ data: [{ id: "claude", reasoning_levels: ["low"] }] });
    },
  });
  const selected = select("claude", "anthropic-messages", "");
  const failed = await resolver.resolve(selected);
  assert.equal(failed.diagnostics[0].code, "DISCOVERY_FAILED");
  assert.equal(failed.fields["serverTools.webSearch"].value, true);
  const caps = await resolver.resolve(selected);
  assert.equal(caps.fields["serverTools.webSearch"].value, true);
  assert.deepEqual(caps.reasoningEffort.efforts, ["low"]);
  assert.equal(calls.length, 3);
  assert.equal(calls[0][1]["x-api-key"], "test");
  assert.deepEqual(calls[1], [catalog, { Authorization: "Bearer test" }]);
});

test("explicit effort still loads metadata, but unsupported reasoning and HTTP errors stop fallback", async () => {
  for (const status of [200, 302, 401, 403, 429, 500]) {
    let count = 0;
    const resolver = createModelCapabilityResolver({
      async fetch(url, init) {
        count++;
        assert.equal(init.redirect, "error");
        return status === 200 ? Response.json({ thinking: false }) : new Response(null, { status });
      },
    });
    const manual = await resolver.resolve({ ...gemini, capabilities: { reasoning: { efforts: ["custom"] } } });
    assert.equal(manual.reasoningEffort.source, "user");
    const result = await resolver.resolve(gemini);
    assert.equal(result.reasoningEffort.status, status === 200 ? "unsupported" : "unknown");
    assert.equal(result.diagnostics.length, status === 200 ? 0 : 1);
    assert.equal(count, status === 200 ? 1 : 2);
  }
});

test("gateway metadata survives effort overrides and respects connection and adapter constraints", async () => {
  const resolver = createModelCapabilityResolver({
    async fetch() {
      return Response.json({
        data: [
          {
            id: "codex/a",
            context_window: 272000,
            max_context_window: 872000,
            max_input_tokens: 250000,
            max_output_tokens: 128000,
            modalities: { input: ["text", "audio", "pdf"], output: ["image", "text"] },
            tool_call: false,
            supported_parameters: ["tools", "tool_choice", "response_format", "tools"],
            native_endpoints: ["/v1/responses"],
            service_tiers: [{ id: "priority", name: "Fast" }],
            api_capabilities: { anthropic_messages: {}, unavailable: false },
            pricing: {
              prompt: "0.000008",
              completion: "0.00004",
              input_cache_read: "0.0000004",
              input_cache_write: "0.00001",
            },
          },
        ],
      });
    },
  });
  const selection = select("codex/a");
  const caps = await resolver.resolve({
    ...selection,
    capabilities: { reasoning: { efforts: ["manual"] }, fields: { "input.image": true } },
    providerConfig: { ...selection.providerConfig, capabilities: { fields: { maxInputTokens: 150000 } } },
  });
  assert.deepEqual(caps.reasoningEffort.efforts, ["manual"]);
  assert.equal(caps.fields.contextWindowTokens.value, 272000);
  assert.equal(caps.fields.maxInputTokens.value, 150000);
  assert.equal(caps.layers.model.maxInputTokens.value, 250000);
  assert.equal(caps.fields["input.image"].source, "user");
  assert.equal(caps.layers.model["input.audio"].value, true);
  assert.equal(caps.fields["input.audio"].status, "unsupported");
  assert.equal(caps.fields["output.image"].value, true);
  assert.deepEqual(caps.fields.fileTypes.value, ["application/pdf"]);
  assert.deepEqual(caps.fields.inputModalities.value, ["text", "audio", "pdf"]);
  assert.equal(caps.fields.tools.status, "unsupported");
  assert.equal(caps.fields["structuredOutput.json"].value, true);
  assert.equal(caps.fields["structuredOutput.jsonSchema"].status, "unknown");
  assert.deepEqual(caps.fields.supportedParameters.value, ["tools", "tool_choice", "response_format"]);
  assert.deepEqual(caps.fields.serviceTiers.value, ["priority"]);
  assert.deepEqual(caps.fields.nativeEndpoints.value, ["/v1/responses"]);
  assert.deepEqual(caps.fields.nativeProtocols.value, ["anthropic_messages"]);
  assert.deepEqual(caps.tokenPrices, {
    inputUsdPerMillion: 8,
    outputUsdPerMillion: 40,
    cachedReadUsdPerMillion: 0.4,
    cachedWriteUsdPerMillion: 10,
  });
  const other = await resolver.resolve(select("a"));
  assert.equal(other.tokenPrices, undefined);
  assert.equal(other.fields.maxInputTokens.status, "unknown");
});

test("OpenRouter architecture, structured output, reasoning flags and long-prompt rates", async () => {
  const resolver = createModelCapabilityResolver({
    async fetch() {
      return Response.json({
        data: [
          {
            id: "openai/test",
            architecture: { input_modalities: ["text", "file"], output_modalities: ["text", "audio"] },
            context_length: 1050000,
            top_provider: { max_completion_tokens: 128000 },
            reasoning: { mandatory: true, default_enabled: false, persistent: true, supports_max_tokens: false },
            supported_parameters: ["tools", "structured_outputs"],
            pricing: {
              prompt: "8e-6",
              completion: "0.00004",
              overrides: [{ min_prompt_tokens: 272000, prompt: "0.000016", completion: "0.00006" }],
            },
          },
        ],
      });
    },
  });
  const caps = await resolver.resolve(select("openai/test"));
  assert.equal(caps.fields["input.file"].value, true);
  assert.equal(caps.fields["input.image"].status, "unsupported");
  assert.equal(caps.layers.model["output.audio"].value, true);
  assert.equal(caps.fields.maxOutputTokens.value, 128000);
  assert.equal(caps.fields.tools.value, true);
  assert.equal(caps.fields["structuredOutput.jsonSchema"].value, true);
  assert.equal(caps.fields["reasoning.defaultEnabled"].status, "unsupported");
  assert.equal(caps.fields["reasoning.persistent"].value, true);
  assert.deepEqual(caps.tokenPrices.tiers, [
    { minInputTokens: 272000, inputUsdPerMillion: 16, outputUsdPerMillion: 60 },
  ]);
  for (const parameters of [
    { reasoningEffort: "none" },
    { thinking: "disabled" },
    { thinking: { type: "enabled", budgetTokens: 1000 } },
  ])
    assert.equal(validateModelRequest({ messages: [], tools: [] }, caps, { parameters }).status, "invalid");
});

test("model preflight uses live limits and prices before generation, refreshes and preserves configured prices", async () => {
  let count = 0;
  const resolver = createModelCapabilityResolver({
    async fetch() {
      count++;
      return Response.json({
        data: [
          {
            id: "gpt-5.4-mini",
            context_length: 500000,
            max_output_tokens: 150000,
            max_input_tokens: 100,
            pricing: { prompt: count === 1 ? "0" : "0.000003", completion: "0.000002" },
          },
        ],
      });
    },
  });
  const selection = select("gpt-5.4-mini");
  const model = createBuiltinProviderModel(selection, { resolver });
  const signal = AbortSignal.timeout(10000);
  const request = { messages: [{ role: "user", content: [{ type: "text", text: "x".repeat(800) }] }], tools: [] };
  await assert.rejects(model.preflight(request, { signal }), /maxInputTokens/);
  assert.deepEqual(model.limits, { contextWindowTokens: 500000, maxInputTokens: 100, maxOutputTokens: 150000 });
  assert.equal(model.tokenPrices.inputUsdPerMillion, 0);
  const version = model.capabilityVersion;
  await model.refreshCapabilities();
  assert.notEqual(model.capabilityVersion, version);
  assert.equal(model.tokenPrices.inputUsdPerMillion, 3);
  const tokenPrices = { inputUsdPerMillion: 5, outputUsdPerMillion: 7 };
  const custom = createBuiltinProviderModel(
    { ...selection, options: { tokenPrices, maxOutputTokens: 150001 } },
    { resolver },
  );
  await assert.rejects(custom.preflight({ messages: [], tools: [] }, { signal }), /maxOutputTokens/);
  assert.deepEqual(custom.tokenPrices, tokenPrices);
  assert.equal(count, 2);
});

test("bad catalog fields and non-USD quotes cannot poison independent capabilities", async () => {
  for (const pricing of [
    { prompt: "-1", completion: "1" },
    { prompt: "", completion: 1 },
    { prompt: 1, completion: 1, currency: "CNY" },
    { prompt: "1", completion: "2", unit: "million" },
  ]) {
    const resolver = createModelCapabilityResolver({
      async fetch() {
        return Response.json({
          data: [
            {
              id: "x",
              context_length: -5,
              max_input_tokens: 1.5,
              max_output_tokens: 4096,
              input_modalities: ["text", null],
              service_tiers: [{}],
              pricing,
            },
          ],
        });
      },
    });
    const result = await resolver.resolve(select("x"));
    assert.equal(result.tokenPrices, undefined);
    assert.equal(result.fields.maxOutputTokens.value, 4096);
    for (const key of ["maxInputTokens", "contextWindowTokens", "input.image", "serviceTiers"])
      assert.equal(result.fields[key].status, "unknown");
  }
});

test("native Gemini input and output ceilings take precedence over supplemental same-origin fields", async () => {
  const resolver = createModelCapabilityResolver({
    async fetch(url) {
      return Response.json(
        url === catalog
          ? { data: [{ id: gemini.model, max_input_tokens: 900, max_output_tokens: 80, tool_call: true }] }
          : {
              name: "models/" + gemini.model,
              inputTokenLimit: 1000,
              outputTokenLimit: 100,
              reasoning_levels: ["high"],
            },
      );
    },
  });
  const caps = await resolver.resolve(gemini);
  assert.equal(caps.fields.maxInputTokens.value, 1000);
  assert.equal(caps.fields.maxOutputTokens.value, 100);
  assert.equal(caps.fields.tools.source, "provider");
  assert.deepEqual(caps.reasoningEffort.efforts, ["high"]);
});

test("a real local provider response uses its catalog prices unless the host supplied rates", async (t) => {
  const service = await startService(t);
  service.state.pricing = { prompt: "0.000002", completion: "0.000008" };
  const model = createBuiltinProviderModel(localSelection(service.baseURL));
  const may = new May({ model, context: new InMemoryContext() });
  const first = await may.run({ input: "estimate" }).result;
  assert.equal(first.budget.costUsd, 28 / 1e6);
  const override = await may.run({
    input: "override",
    runBudget: { tokenPrices: { inputUsdPerMillion: 1, outputUsdPerMillion: 2 } },
  }).result;
  assert.equal(override.budget.costUsd, 8 / 1e6);
  assert.equal(service.state.catalogs, 1);
  assert.equal(service.state.requests.length, 2);
});

test("Messages preflight accounts for the protocol default output reservation", async () => {
  const selected = select("small", "anthropic-messages", "");
  const resolver = createModelCapabilityResolver({
    async fetch() {
      return Response.json({ data: [{ id: "small", max_output_tokens: 2048 }] });
    },
  });
  const request = { messages: [], tools: [] };
  const options = { signal: new AbortController().signal };
  await assert.rejects(
    createBuiltinProviderModel(selected, { resolver }).preflight(request, options),
    /maxOutputTokens must not exceed 2048/,
  );
  await createBuiltinProviderModel({ ...selected, options: { maxTokens: 1024 } }, { resolver }).preflight(
    request,
    options,
  );
});

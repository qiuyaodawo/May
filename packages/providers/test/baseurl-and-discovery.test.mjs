import assert from "node:assert/strict";
import test from "node:test";
import {
  AnthropicModel,
  createBuiltinProviderModel,
  createKimiFormulaTools,
  createModelCapabilityResolver,
  DeepSeekModel,
  GeminiModel,
  KimiFormulaError,
  KimiModel,
  OpenAIChatCompletionsModel,
  OpenAIResponsesModel,
  ProviderConfigurationError,
  ZhipuModel,
} from "../dist/index.js";
import { serverToolOrigin } from "../dist/web-search.js";

test("PROV-10: all provider constructors reject non-HTTP(S), credentialed, query, or fragment baseURLs and serverToolOrigin strips credentials", () => {
  const invalidUrls = [
    "file:///etc/passwd",
    "https://user:pass@proxy.example/v1",
    "https://proxy.example/v1?api_key=secret",
    "https://proxy.example/v1?",
    "https://proxy.example/v1#fragment",
    "https://proxy.example/v1#",
    "not a url",
  ];
  const models = [
    AnthropicModel,
    OpenAIResponsesModel,
    OpenAIChatCompletionsModel,
    DeepSeekModel,
    KimiModel,
    ZhipuModel,
    GeminiModel,
  ];
  for (const Model of models) {
    for (const baseURL of invalidUrls) {
      assert.throws(() => new Model({ apiKey: "key", model: "test-model", baseURL }), TypeError);
    }
  }
  assert.throws(
    () =>
      createBuiltinProviderModel({
        profile: "test",
        provider: "openai",
        adapter: "openai-responses",
        model: "gpt-test",
        providerConfig: { adapter: "openai-responses", apiKey: "key", baseURL: "https://user:pass@proxy.example/v1" },
        options: {},
      }),
    ProviderConfigurationError,
  );

  const sanitized = serverToolOrigin(
    "anthropic-messages",
    "claude",
    "https://user:pass@proxy.example/v1/?api_key=secret#frag",
    undefined,
  );
  assert.equal(sanitized.baseURL, "https://proxy.example/v1");
});

test("PROV-13: discovery cancels non-2xx/404 response bodies, avoids stale WeakMap caching, and strips Gemini models/ prefix", async () => {
  let cancelledCount = 0;
  function trackedResponse(status, body = "error") {
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(body));
          controller.close();
        },
        cancel() {
          cancelledCount += 1;
        },
      }),
      { status },
    );
  }

  let anthropicCalls = 0;
  const requestedUrls = [];
  const resolver = createModelCapabilityResolver({
    fetch: async (url) => {
      const target = String(url);
      requestedUrls.push(target);
      if (target.startsWith("https://anthropic.test/")) {
        anthropicCalls += 1;
        return Response.json({
          data: [
            {
              id: "claude-test",
              context_window: 32000,
              max_output_tokens: 4096,
              input_modalities: ["text"],
              effort: { supported_levels: anthropicCalls === 1 ? ["low"] : ["low", "high"] },
              capabilities: { server_tools: { web_search: { supported: true } } },
            },
          ],
        });
      }
      if (target.startsWith("https://gemini.test/")) {
        return Response.json({ supported_reasoning_levels: ["low", "high"] });
      }
      return trackedResponse(404, "not found");
    },
  });

  const anthropicSelection = {
    profile: "claude",
    provider: "anthropic",
    adapter: "anthropic-messages",
    model: "claude-test",
    providerConfig: { adapter: "anthropic-messages", apiKey: "key", baseURL: "https://anthropic.test" },
    options: {},
    capabilities: { reasoning: { efforts: ["medium"] } },
  };
  await resolver.resolve(anthropicSelection);
  assert.equal(anthropicCalls, 1);

  const withoutExplicitReasoning = { ...anthropicSelection, capabilities: undefined };
  const refreshed = await resolver.resolve(withoutExplicitReasoning, { refresh: true });
  assert.deepEqual(refreshed.reasoningEffort, { status: "known", source: "provider", efforts: ["low", "high"] });
  assert.equal(anthropicCalls, 2);

  const geminiCaps = await resolver.resolve({
    profile: "gemini",
    provider: "google",
    adapter: "google-gemini",
    model: "models/gemini-2.5-pro",
    providerConfig: { adapter: "google-gemini", apiKey: "key", baseURL: "https://gemini.test/v1beta" },
    options: {},
  });
  assert.deepEqual(geminiCaps.reasoningEffort, { status: "known", source: "provider", efforts: ["low", "high"] });
  assert.ok(requestedUrls.includes("https://gemini.test/v1beta/models/gemini-2.5-pro"));

  await resolver.resolve({
    profile: "missing",
    provider: "openai",
    adapter: "openai-responses",
    model: "missing-model",
    providerConfig: { adapter: "openai-responses", apiKey: "key", baseURL: "https://missing.test/v1" },
    options: {},
  });
  assert.equal(cancelledCount, 1, "404 discovery response body must be cancelled");

  await assert.rejects(
    createKimiFormulaTools({
      apiKey: "key",
      baseURL: "https://moonshot.test/v1",
      uri: "moonshot/web-search:latest",
      fetch: async () => trackedResponse(502, "bad gateway"),
    }),
    KimiFormulaError,
  );
  assert.equal(cancelledCount, 2, "non-2xx Kimi Formula response body must be cancelled");
});

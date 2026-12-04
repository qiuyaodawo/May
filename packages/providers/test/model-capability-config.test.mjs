import assert from "node:assert/strict";
import test from "node:test";
import { parseMayConfig } from "@sortedyuan/config";

test("校验能力配置并保留reasoning覆盖配置的兼容性", () => {
  const config = parseMayConfig({
    providers: { local: { adapter: "openai-chat-completions", capabilities: { fields: { "input.audio": false } } } },
    models: {
      local: {
        provider: "local",
        model: "local-echo",
        capabilities: {
          reasoning: { efforts: ["low", "high"], defaultEffort: "low" },
          fields: { "input.image.sources": ["base64"], maxImages: 4 },
        },
      },
    },
  });
  assert.equal(config.providers.local.capabilities.fields["input.audio"], false);
  assert.deepEqual(config.models.local.capabilities.reasoning.efforts, ["low", "high"]);
  assert.throws(
    () => parseMayConfig({ providers: { local: { adapter: "custom", capabilities: { fields: { maxImages: 0 } } } } }),
    /fields\.maxImages must be >= 1/,
  );
  assert.throws(
    () =>
      parseMayConfig({
        providers: { local: { adapter: "custom", capabilities: { fields: { "input.image.sources": ["disk"] } } } },
      }),
    /fields\.input\.image\.sources\.0 must be equal to one of the allowed values/,
  );
});

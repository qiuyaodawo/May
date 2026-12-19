import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { assistantMessage, temporaryDirectory } from "./fixtures/application.mjs";

import { createModelCapabilityResolver } from "@sortedyuan/providers";
import { MayConfigWriteError } from "@sortedyuan/config";
import { InMemoryContextFactory } from "@sortedyuan/may/context";

import { openConfiguredMaybeCode } from "../dist/index.js";
import { createMaybeCodeSlashCommandSuggester } from "../dist/slash-command-suggestions.js";
import { executeMaybeCodeSlashCommand } from "../dist/slash-command-execution.js";
import { resolveMaybeCodeRetry } from "../dist/configured-resolvers.js";

test("switches configured model profiles by prefix without changing sessions", async (t) => {
  const directory = await temporaryDirectory(t);
  const created = [];
  const persistedDefaults = [];
  const app = await openConfiguredMaybeCode(
    { git: false, workspace: directory, dataDirectory: join(directory, "data"), autoResume: false },
    {
      async loadConfig() {
        return {
          path: join(directory, "config.json"),
          providers: {
            cliproxy: {
              adapter: "openai-responses",
              apiKey: "test",
            },
          },
          models: {
            "cliproxy-low": {
              provider: "cliproxy",
              model: "gpt-model",
              options: { reasoningEffort: "low" },
            },
            "cliproxy-high": {
              provider: "cliproxy",
              model: "gpt-model",
              options: { reasoningEffort: "high" },
            },
          },
          defaultModel: "cliproxy-high",
          apps: { maybecode: { retry: false, requestRecording: "off" } },
        };
      },
      createModel(selection) {
        created.push(selection.profile);
        return {
          async *stream() {
            yield {
              type: "response.completed",
              message: assistantMessage(selection.profile),
            };
          },
        };
      },
      async persistDefaultModel(profile) {
        persistedDefaults.push(profile);
      },
    },
  );

  const sessionId = app.sessionId;
  await (
    await app.submit({ input: "before" })
  ).result;
  const suggest = createMaybeCodeSlashCommandSuggester(app);
  assert.deepEqual(
    (await suggest("/model cliproxy-")).map((item) => item.label),
    ["cliproxy-low", "cliproxy-high"],
  );

  assert.deepEqual(
    (await suggest("/model clip ")).map((item) => item.label),
    ["--default"],
  );
  const switched = await executeMaybeCodeSlashCommand("/model clip --default", app);
  assert.equal(switched.type, "model.switched");
  assert.equal(switched.profile, "cliproxy-low");
  assert.equal(app.sessionId, sessionId);
  assert.equal(app.models.current.profile, "cliproxy-low");
  assert.deepEqual(created, ["cliproxy-high", "cliproxy-low"]);
  assert.deepEqual(persistedDefaults, ["cliproxy-low"]);
  assert.deepEqual(
    (await app.models.listModels()).filter((model) => model.isDefault).map((model) => model.name),
    ["cliproxy-low"],
  );
  assert.equal((await (await app.submit({ input: "after" })).result).message.content[0].text, "cliproxy-low");
  assert.equal((await executeMaybeCodeSlashCommand("/model", app)).type, "model.selection.requested");
  await app.close();
});

test("setDefaultModel updates in-memory default and emits event on post-rename directory sync error, but not on pre-rename error", async (t) => {
  const directory = await temporaryDirectory(t);
  const configPath = join(directory, "config.json");
  let nextError;
  const app = await openConfiguredMaybeCode(
    { git: false, workspace: directory, dataDirectory: join(directory, "data"), autoResume: false },
    {
      async loadConfig() {
        return {
          path: configPath,
          providers: { local: { adapter: "openai-responses", apiKey: "test" } },
          models: {
            first: { provider: "local", model: "m1" },
            second: { provider: "local", model: "m2" },
          },
          defaultModel: "first",
          apps: { maybecode: { retry: false, requestRecording: "off" } },
        };
      },
      createModel(selection) {
        return {
          async *stream() {
            yield { type: "response.completed", message: assistantMessage(selection.profile) };
          },
        };
      },
      async persistDefaultModel() {
        if (nextError !== undefined) throw nextError;
      },
    },
  );
  const defaultEvents = [];
  const eventReader = (async () => {
    for await (const event of app.events) {
      if (event.type === "model.default.changed") defaultEvents.push(event.profile);
    }
  })();
  try {
    // Pre-rename failure (replaced: false) must NOT update in-memory default or emit event.
    nextError = new MayConfigWriteError(configPath, "lock conflict", { replaced: false });
    await assert.rejects(
      app.models.setDefaultModel("second"),
      (error) => error instanceof MayConfigWriteError && !error.replaced,
    );
    assert.deepEqual(
      (await app.models.listModels()).filter((model) => model.isDefault).map((model) => model.name),
      ["first"],
    );
    assert.deepEqual(defaultEvents, []);

    // Post-rename directory sync failure (replaced: true) MUST sync in-memory default & emit event, then rethrow.
    nextError = new MayConfigWriteError(configPath, "directory sync failed", { replaced: true });
    await assert.rejects(
      app.models.setDefaultModel("second"),
      (error) => error instanceof MayConfigWriteError && error.replaced,
    );
    assert.deepEqual(
      (await app.models.listModels()).filter((model) => model.isDefault).map((model) => model.name),
      ["second"],
    );
  } finally {
    await app.close();
    await eventReader;
  }
  assert.deepEqual(defaultEvents, ["second"]);
});

test("switches supported reasoning effort without duplicating model profiles", async (t) => {
  const directory = await temporaryDirectory(t);
  const createdEfforts = [];
  const app = await openConfiguredMaybeCode(
    { git: false, workspace: directory, dataDirectory: join(directory, "data"), autoResume: false },
    {
      capabilityResolver: createModelCapabilityResolver({
        async fetch() {
          return Response.json({
            data: [
              { id: "deepseek-v4-pro", effort: { supported_levels: ["low", "high", "max"], default_level: "high" } },
            ],
          });
        },
      }),
      async loadConfig() {
        return {
          path: join(directory, "config.json"),
          providers: {
            deepseek: { adapter: "deepseek-chat", apiKey: "test", baseURL: "http://127.0.0.1:1" },
          },
          models: {
            reasoner: {
              provider: "deepseek",
              model: "deepseek-v4-pro",
            },
          },
          defaultModel: "reasoner",
          apps: { maybecode: { retry: false, requestRecording: "off" } },
        };
      },
      createModel(selection) {
        createdEfforts.push(selection.options.reasoningEffort);
        return {
          async *stream() {
            yield {
              type: "response.completed",
              message: assistantMessage("ok"),
            };
          },
        };
      },
    },
  );

  const sessionId = app.sessionId;
  const suggest = createMaybeCodeSlashCommandSuggester(app);
  assert.deepEqual(
    (await suggest("/effort ")).map((item) => item.label),
    ["default", "low", "high", "max"],
  );
  const changed = await executeMaybeCodeSlashCommand("/effort m", app);
  assert.equal(changed.type, "effort.changed");
  assert.equal(changed.state.effectiveEffort, "max");
  assert.equal(changed.state.source, "provider");
  assert.equal(app.sessionId, sessionId);

  const restored = await executeMaybeCodeSlashCommand("/effort default", app);
  assert.equal(restored.type, "effort.changed");
  assert.equal(restored.state.effectiveEffort, "high");
  assert.deepEqual(createdEfforts, [undefined, "max", undefined]);
  await app.close();
});

test("does not enable provider-native automatic compaction by default", async (t) => {
  const opened = await openWithCapturedOpenAIContext(t, {});

  assert.deepEqual(opened.strategyNames, ["prune-old-tool-results", "summary-tail"]);
  await opened.app.close();
});

test("selects independent automatic compaction modes", async (t) => {
  for (const [mode, expected] of [
    ["prune-summary", ["prune-old-tool-results", "summary-tail"]],
    ["history-reference", ["history-reference"]],
    ["provider-native", ["openai-responses-compact"]],
  ]) {
    const opened = await openWithCapturedOpenAIContext(t, {
      maybecode: { autoCompaction: { mode } },
    });
    assert.deepEqual(opened.strategyNames, expected);
    await opened.app.close();
  }
});

test("validates automatic compaction mode", async (t) => {
  for (const mode of ["unknown", true, null]) {
    await assert.rejects(
      openWithCapturedOpenAIContext(t, { maybecode: { autoCompaction: { mode } } }),
      /apps\.maybecode\.autoCompaction\.mode must be equal to one of the allowed values/,
    );
  }
});

test("validates automatic compaction configuration shape", async (t) => {
  await assert.rejects(
    openWithCapturedOpenAIContext(t, {
      maybecode: { autoCompaction: true },
    }),
    /apps\.maybecode\.autoCompaction must be object/,
  );
});

test("resolves and validates MaybeCode model retry configuration", () => {
  const base = { path: "config.json", providers: {}, models: {} };
  assert.deepEqual(resolveMaybeCodeRetry(base), {});
  assert.equal(
    resolveMaybeCodeRetry({
      ...base,
      apps: { maybecode: { retry: false } },
    }),
    false,
  );
  assert.deepEqual(
    resolveMaybeCodeRetry({
      ...base,
      apps: {
        maybecode: {
          retry: {
            maxAttempts: 4,
            baseDelayMs: 100,
            maxDelayMs: 2000,
            jitterRatio: 0.1,
          },
        },
      },
    }),
    {
      maxAttempts: 4,
      baseDelayMs: 100,
      maxDelayMs: 2000,
      jitterRatio: 0.1,
    },
  );
  assert.throws(
    () =>
      resolveMaybeCodeRetry({
        ...base,
        apps: { maybecode: { retry: { maxAttempts: 0 } } },
      }),
    /apps\.maybecode\.retry\.maxAttempts must be >= 1/u,
  );
  assert.throws(
    () =>
      resolveMaybeCodeRetry({
        ...base,
        apps: { maybecode: { retry: { baseDelayMs: 9000 } } },
      }),
    /baseDelayMs cannot exceed maxDelayMs/u,
  );
});

test("configured MaybeCode automatically retries transient model failures", async (t) => {
  const directory = await temporaryDirectory(t);
  let attempts = 0;
  const app = await openConfiguredMaybeCode(
    { git: false, workspace: directory, dataDirectory: join(directory, "data"), autoResume: false, subagents: false },
    {
      async loadConfig() {
        return {
          path: join(directory, "config.json"),
          providers: {
            deepseek: { adapter: "deepseek-chat", apiKey: "test", baseURL: "http://127.0.0.1:1" },
          },
          models: {
            chat: { provider: "deepseek", model: "deepseek-chat" },
          },
          defaultModel: "chat",
          apps: {
            maybecode: {
              requestRecording: "off",
              retry: {
                maxAttempts: 2,
                baseDelayMs: 0,
                maxDelayMs: 0,
                jitterRatio: 0,
              },
            },
          },
        };
      },
      createModel() {
        return {
          async *stream() {
            attempts += 1;
            if (attempts === 1) {
              throw Object.assign(new Error("service unavailable"), {
                status: 503,
              });
            }
            yield {
              type: "response.completed",
              message: assistantMessage("recovered"),
            };
          },
        };
      },
    },
  );

  const result = await (await app.submit({ input: "hello" })).result;
  assert.equal(result.message.content[0].text, "recovered");
  assert.equal(attempts, 2);
  await app.close();
});

async function openWithCapturedOpenAIContext(t, apps) {
  const directory = await temporaryDirectory(t);
  let contextOptions;
  const app = await openConfiguredMaybeCode(
    {
      git: false,
      workspace: directory,
      dataDirectory: join(directory, "data"),
      autoResume: false,
      contextFactory: {
        create(options) {
          contextOptions = options;
          return new InMemoryContextFactory().create(options);
        },
      },
    },
    {
      capabilityResolver: createModelCapabilityResolver({ discoveries: [] }),
      async loadConfig() {
        return {
          path: join(directory, "config.json"),
          providers: {
            openai: {
              adapter: "openai-responses",
              apiKey: "test",
            },
          },
          models: {
            gpt: {
              provider: "openai",
              model: "gpt-5.4",
              contextWindowTokens: 128_000,
              maxOutputTokens: 8192,
            },
          },
          defaultModel: "gpt",
          apps,
        };
      },
    },
  );
  return {
    app,
    strategyNames: contextOptions.autoCompactionStrategies.map((strategy) => strategy.name),
  };
}

test("uses catalog limits before the first Context and after switching configured profiles", async (t) => {
  const directory = await temporaryDirectory(t);
  let catalogs = 0;
  const app = await openConfiguredMaybeCode(
    { git: false, workspace: directory, dataDirectory: join(directory, "data"), autoResume: false },
    {
      capabilityResolver: createModelCapabilityResolver({
        async fetch() {
          catalogs++;
          return Response.json({
            data: [
              { id: "first", context_window: 10000, max_input_tokens: 7000, max_output_tokens: 2000 },
              { id: "second", context_length: 32000, top_provider: { max_completion_tokens: 4096 } },
              { id: "full", context_length: 32000, max_output_tokens: 32000 },
              { id: "extra", context_length: 128000 },
            ],
          });
        },
      }),
      async loadConfig() {
        return {
          path: join(directory, "config.json"),
          providers: { gateway: { adapter: "openai-responses", apiKey: "test", baseURL: "https://gateway.test/v1" } },
          models: {
            full: { provider: "gateway", model: "full" },
            first: { provider: "gateway", model: "first" },
            second: { provider: "gateway", model: "second" },
          },
          defaultModel: "first",
        };
      },
    },
  );
  t.after(() => app.close());
  const first = await app.inspectContext();
  assert.equal(first.contextWindowTokens, 10000);
  assert.equal(first.inputBudgetTokens, 7000);
  assert.equal(first.compactTriggerTokens, 7000);
  assert.equal(first.reservedTokens, 2000);
  assert.equal((await app.models.listModels()).length, 3);
  await app.models.switchModel("second");
  const second = await app.inspectContext();
  assert.equal(second.contextWindowTokens, 32000);
  assert.equal(second.inputBudgetTokens, 27904);
  await app.models.switchModel("full");
  const full = await app.inspectContext();
  assert.equal(full.inputBudgetTokens, 32000);
  assert.equal(full.compactTriggerTokens, 28800);
  assert.equal(catalogs, 1);
});

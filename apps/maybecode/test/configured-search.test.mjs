import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { applicationServices } from "@sortedyuan/may";
import { openConfiguredMaybeCode } from "../dist/configured.js";
import { createMaybeCodeModel } from "../dist/model.js";
import { createTestWorkspace } from "./fixtures/workspace.mjs";

test("configured MaybeCode selects host search per model and enforces webSearch: false", async (t) => {
  const workspace = await createTestWorkspace(t);
  const configPath = join(workspace, "may.json");
  const configured = {
    providers: {
      openai: { adapter: "openai-responses", apiKey: "offline-construction-only", options: { webSearch: {} } },
      deepseek: { adapter: "deepseek-chat", apiKey: "offline-construction-only" },
    },
    models: {
      server: { provider: "openai", model: "gpt-4.1" },
      plain: { provider: "openai", model: "gpt-4.1", options: { webSearch: false } },
      deepseek: { provider: "deepseek", model: "deepseek-chat" },
    },
    defaultModel: "server",
    apps: {
      maybecode: {
        webSearch: { hostTool: { backend: "deepseek", provider: "deepseek" } },
        git: false,
        subagents: false,
        skills: false,
        requestRecording: "off",
        retry: false,
        observability: false,
      },
    },
  };
  await writeFile(configPath, JSON.stringify(configured));
  const app = await openConfiguredMaybeCode({
    workspace,
    configPath,
    dataDirectory: join(workspace, ".data"),
    goals: false,
  });
  const tools = () => [...app.application.agent.getService(applicationServices.toolSources).snapshot()];
  try {
    assert.equal(
      tools().some((tool) => tool.name === "web_search"),
      false,
    );
    assert.match(app.models.current.searchStatus, /Server search enabled/u);
    await app.models.switchModel("plain");
    assert.equal(tools().filter((tool) => tool.name === "web_search").length, 1);
    assert.match(app.models.current.searchStatus, /Host search: deepseek/u);
    await app.models.switchModel("server");
    assert.equal(
      tools().some((tool) => tool.name === "web_search"),
      false,
    );
  } finally {
    await app.close();
  }
  configured.apps.maybecode.webSearch = false;
  await writeFile(configPath, JSON.stringify(configured));
  let selectedOptions;
  const disabled = await openConfiguredMaybeCode(
    { workspace, configPath, dataDirectory: join(workspace, ".disabled"), goals: false },
    {
      createModel(selection) {
        selectedOptions = selection.options;
        return createMaybeCodeModel(selection);
      },
    },
  );
  try {
    assert.equal(disabled.models.current.searchStatus, "Search disabled");
    assert.equal(
      [...disabled.application.agent.getService(applicationServices.toolSources).snapshot()].some(
        (tool) => tool.name === "web_search",
      ),
      false,
    );
    assert.equal(selectedOptions.webSearch, false);
    await disabled.models.switchModel("deepseek");
    assert.equal(disabled.models.current.searchStatus, "Search disabled");
  } finally {
    await disabled.close();
  }
  configured.providers.openai.adapter = "openai-chat-completions";
  configured.models.server.model = "gpt-5-search-api";
  configured.providers.openai.options = {};
  await writeFile(configPath, JSON.stringify(configured));
  await assert.rejects(
    openConfiguredMaybeCode({ workspace, configPath, dataDirectory: join(workspace, ".rejected"), goals: false }),
    /conflicts with webSearch: false/u,
  );
});

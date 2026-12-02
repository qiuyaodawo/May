import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import { checkMayConfigStatus, saveInitialMayConfig } from "../dist/main/config-setup.js";
import { classifyInboxWorkspaces } from "../dist/renderer/inbox-view.js";

test("config-setup detects missing config, writes atomic ~/.may/config.json, and rejects overwrite or bad input", async (t) => {
  const dir = await createTestDirectory(t, "desktop-onboarding");
  const configPath = join(dir, ".may", "config.json");

  const initial = await checkMayConfigStatus(configPath);
  assert.equal(initial.exists, false);
  assert.equal(initial.configPath, configPath);

  await assert.rejects(
    saveInitialMayConfig(
      {
        adapter: "openai-responses",
        baseURL: "ftp://invalid.example.com",
        model: "gpt-4.1",
        credentialMode: "env",
        apiKeyEnv: "OPENAI_API_KEY",
      },
      configPath,
    ),
    /http/,
  );

  const saved = await saveInitialMayConfig(
    {
      adapter: "anthropic-messages",
      baseURL: "https://api.anthropic.com",
      model: "claude-sonnet-4-5",
      credentialMode: "env",
      apiKeyEnv: "ANTHROPIC_API_KEY",
    },
    configPath,
  );
  assert.equal(saved.exists, true);

  const after = await checkMayConfigStatus(configPath);
  assert.equal(after.exists, true);

  const parsed = JSON.parse(await readFile(configPath, "utf8"));
  assert.equal(parsed.defaultModel, "default");
  assert.equal(parsed.providers.primary.adapter, "anthropic-messages");
  assert.equal(parsed.providers.primary.apiKeyEnv, "ANTHROPIC_API_KEY");
  assert.equal(parsed.models.default.model, "claude-sonnet-4-5");

  // Second create must fail rather than silently clobbering existing config
  await assert.rejects(
    saveInitialMayConfig(
      {
        adapter: "openai-responses",
        baseURL: "https://api.openai.com/v1",
        model: "gpt-4.1",
        credentialMode: "key",
        apiKey: "sk-test-key",
      },
      configPath,
    ),
  );
});

test("classifyInboxWorkspaces separates Needs Attention, Working, and Idle workspaces", () => {
  const workspaces = [
    { id: "ws-approval", name: "Repo A", path: "/a", kind: "managed", createdAt: 1, lastOpenedAt: 10 },
    { id: "ws-error", name: "Repo B", path: "/b", kind: "managed", createdAt: 2, lastOpenedAt: 20 },
    { id: "ws-running", name: "Repo C", path: "/c", kind: "managed", createdAt: 3, lastOpenedAt: 30 },
    { id: "ws-starting", name: "Repo D", path: "/d", kind: "attached", createdAt: 4, lastOpenedAt: 40 },
    { id: "ws-idle", name: "Repo E", path: "/e", kind: "managed", createdAt: 5, lastOpenedAt: 50 },
    { id: "ws-stopped", name: "Repo F", path: "/f", kind: "managed", createdAt: 6, lastOpenedAt: 60 },
  ];
  const runtimes = new Map([
    ["ws-approval", { workspaceId: "ws-approval", status: "running", activeRun: true, pendingApprovals: 2 }],
    ["ws-error", { workspaceId: "ws-error", status: "error", error: "host crashed" }],
    ["ws-running", { workspaceId: "ws-running", status: "running", activeRun: true, pendingApprovals: 0 }],
    ["ws-starting", { workspaceId: "ws-starting", status: "starting" }],
    ["ws-idle", { workspaceId: "ws-idle", status: "running", activeRun: false, pendingApprovals: 0 }],
  ]);

  const inbox = classifyInboxWorkspaces(workspaces, runtimes);
  assert.equal(inbox.attentionCount, 2);
  assert.deepEqual(
    inbox.attention.map((i) => i.workspace.id),
    ["ws-approval", "ws-error"],
  );
  assert.deepEqual(
    inbox.working.map((i) => i.workspace.id),
    ["ws-running", "ws-starting"],
  );
  assert.deepEqual(
    inbox.idle.map((i) => i.workspace.id),
    ["ws-idle", "ws-stopped"],
  );
});

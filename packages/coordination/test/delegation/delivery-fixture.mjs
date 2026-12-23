import { join } from "node:path";
import { defineAgent } from "@sortedyuan/may";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { createTestDirectory } from "@sortedyuan/test-support";
import { SubagentHost, resolveSubagentConfiguration, withRequestBudget } from "../../dist/delegation/index.js";
export const usage = { inputTokens: 4, outputTokens: 1, totalTokens: 5 };
export const response = (text, ...toolCalls) => ({
  type: "response.completed",
  usage,
  message: { role: "assistant", content: [{ type: "text", text }], ...(toolCalls.length ? { toolCalls } : {}) },
});
export const worker = { id: "investigate", agent: "worker", input: "Investigate", files: ["candidate.txt"] };
export const delegate = (background = false) =>
  response("", {
    id: "delegate",
    name: "delegate_tasks",
    input: { tasks: [worker], ...(background ? { background } : {}) },
  });
export const progress = { id: "progress", name: "report_progress", input: { summary: "Found candidate A" } };

export async function runDelegation(t, settings, main, child, tools = []) {
  const workspace = await createTestDirectory(t, "coordination/delegation-delivery");
  const store = new InMemorySessionStore();
  let host;
  const application = await defineAgent({
    model: withRequestBudget({ stream: main }, () => host?.ledger()),
    toolSource: () => host?.tools() ?? [],
    requestRecording: "off",
    permissionPolicy: () => "allow",
  }).open({ store, sessionId: "parent" });
  host = new SubagentHost({
    workspace,
    configuration: resolveSubagentConfiguration(settings),
    dataDirectory: join(workspace, ".data"),
    store,
    sessionId: application.sessionId,
    application,
    model: { stream: child },
    toolSource: () => tools,
    requestRecording: "off",
    providerBodyRecording: false,
    instructions: "Follow the task",
    permissionPolicy: () => "allow",
    autoCompactionMode: "prune-summary",
    loadRequests: async () => [],
    saveRequests: async () => {},
  });
  t.after(async () => {
    await host.close();
    await application.close();
  });
  const run = await host.start({ input: "Help me", record: "Help me" });
  return { run, host };
}

import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { InMemoryPermissionRuleStore, PermissionToolExecutor } from "@sortedyuan/may/permissions";
import { FilePermissionRuleStore } from "@sortedyuan/may/permissions/file-store";
import { testOutputRoot } from "@sortedyuan/test-support";

export const identity = { project: "may", user: "alice", agent: "writer" };

export function policy(check) {
  return {
    decision: "ask",
    grantKey: "docs-markdown",
    persistent: {
      scopeId: JSON.stringify(check.context.scope),
      description: "允许 writer 修改项目 docs 目录中的 Markdown 文件",
    },
  };
}

export async function fixture(t, options = {}) {
  await mkdir(testOutputRoot, { recursive: true });
  const directory = await mkdtemp(join(testOutputRoot, "persistent-executor-"));
  const stores = [];
  const executors = [];
  t.after(async () => {
    for (const executor of executors) await executor.close();
    for (const store of stores) await store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const openStore = async () => {
    const store = await FilePermissionRuleStore.open({ path: join(directory, "permission-rules.json") });
    stores.push(store);
    return store;
  };
  const store = options.memory ? new InMemoryPermissionRuleStore() : await openStore();
  const executor = (settings = {}) => {
    const instance = new PermissionToolExecutor({ policy, ruleStore: store, ...settings });
    executors.push(instance);
    return instance;
  };
  const execution = (settings = {}) => ({
    tool: {
      name: "write",
      description: "追加 Markdown 内容",
      inputSchema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } } },
      permissionVersion: "1",
      async execute(input) {
        await appendFile(input.path, input.content, "utf8");
        return readFile(input.path, "utf8");
      },
      ...settings.tool,
    },
    input: { path: join(directory, "guide.md"), content: "approved\n", ...settings.input },
    context: {
      scope: identity,
      runId: "run_persistent_permissions",
      step: 1,
      toolCallId: "call_write_markdown",
      idempotencyKey: "run_persistent_permissions:1:call_write_markdown",
      signal: new AbortController().signal,
      report() {},
      ...settings.context,
    },
  });
  return { directory, store, openStore, executor, execution };
}

export async function request(instance, execution) {
  const iterator = instance.events[Symbol.asyncIterator]();
  const result = instance.execute(execution);
  let event;
  do {
    event = await iterator.next();
    assert.equal(event.done, false);
  } while (event.value.type !== "approval.requested");
  return { result, request: event.value.request };
}

export async function absent(path) {
  await assert.rejects(stat(path), { code: "ENOENT" });
}

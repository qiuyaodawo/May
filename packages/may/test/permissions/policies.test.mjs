import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  createDeclarativePermissionPolicy,
  createPlanModePermissionPolicy,
  PermissionToolExecutor,
} from "@sortedyuan/may/permissions";
import { createTestDirectory } from "@sortedyuan/test-support";

test("matching declarative denial takes priority over an earlier command or path allow", () => {
  const policy = createDeclarativePermissionPolicy({
    rules: [
      { decision: "allow", tool: "b*", commandPrefix: "git" },
      { decision: "deny", tool: "bash", commandPattern: /reset/u },
      { decision: "allow", tool: "file_write", path: "plans/**" },
      { decision: "deny", tool: "file_write", path: "plans/private/**" },
    ],
  });
  const check = (name, input) => ({
    tool: { name, description: "Test permission", inputSchema: { type: "object" } },
    context: { signal: new AbortController().signal },
    input,
  });
  assert.equal(policy(check("bash", { command: "git status" })), "allow");
  assert.equal(policy(check("bash", { command: "git reset" })), "deny");
  assert.equal(policy(check("file_write", { path: "plans/notes.md" })), "allow");
  assert.equal(policy(check("file_write", { path: "plans/draft/../private/secret.md" })), "deny");
  assert.equal(policy(check("file_write", { path: "plans/../other/notes.md" })), "ask");
});

test("plan writes reach the approved directory and reject traversals and aliased directories", async (t) => {
  const workspace = await createTestDirectory(t, "permission-plan");
  await mkdir(join(workspace, "plans"));
  await mkdir(join(workspace, "other"));
  await symlink(join(workspace, "other"), join(workspace, "plans", "linked"), "junction");
  const policy = createPlanModePermissionPolicy({
    workspace,
    planDirectory: "plans",
    writeTools: { file_write: ({ input }) => [input.path] },
  });
  const executor = new PermissionToolExecutor({ policy });
  t.after(() => executor.close());
  const tool = {
    name: "file_write",
    description: "Write a single file",
    inputSchema: { type: "object" },
    workspaceEffect: "write",
    async execute({ path }) {
      await writeFile(join(workspace, path), "Plan details");
    },
  };
  const context = { runId: "plan", step: 1, toolCallId: "write", signal: new AbortController().signal };
  const execute = (path) => executor.execute({ tool, input: { path }, context });
  await assert.rejects(execute("plans/../other.txt"), /Plan mode/u);
  await assert.rejects(execute("plans/linked/project.md"), /Plan mode/u);
  await execute("plans/project.md");
  assert.equal(await readFile(join(workspace, "plans", "project.md"), "utf8"), "Plan details");
});

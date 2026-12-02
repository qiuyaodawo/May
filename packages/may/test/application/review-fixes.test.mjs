import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { createTestDirectory } from "@sortedyuan/test-support";
import { simpleGit } from "simple-git";
import { AgentWorkspace } from "@sortedyuan/may/application";
import { GitCheckpointError, ProjectGitWorkspace } from "@sortedyuan/may/application/git-workspace";
import { InMemorySessionCatalog, InMemorySessionStore } from "@sortedyuan/may/session";

test("CORE-7: ProjectGitWorkspace blocks case-insensitive .git restoration and symlinked dataRoot/worktreesRoot", async (t) => {
  const root = await createTestDirectory(t, "may/git-workspace-security");
  const workspace = join(root, "repo");
  await mkdir(workspace);
  const git = simpleGit({ baseDir: workspace, maxConcurrentProcesses: 1 });
  await git.init();
  await git.addConfig("user.name", "May test");
  await git.addConfig("user.email", "may-test@example.invalid");
  await git.addConfig("core.autocrlf", "false");
  await git.addConfig("commit.gpgsign", "false");
  await writeFile(join(workspace, "a.txt"), "initial\n");

  const outsideLink = join(root, "link-into-repo");
  try {
    await symlink(workspace, outsideLink, "junction");
  } catch (error) {
    if (error && (error.code === "EPERM" || error.code === "EACCES")) {
      t.skip("symlink creation requires elevated privilege on this host");
      return;
    }
    throw error;
  }

  await assert.rejects(
    ProjectGitWorkspace.open({
      workspace,
      dataRoot: join(outsideLink, "records"),
      worktreesRoot: join(root, "worktrees"),
    }),
    /stored outside the source repository/u,
  );
  await assert.rejects(
    ProjectGitWorkspace.open({
      workspace,
      dataRoot: join(root, "records"),
      worktreesRoot: join(outsideLink, "worktrees"),
    }),
    /stored outside the source repository/u,
  );

  const manager = await ProjectGitWorkspace.open({
    workspace,
    dataRoot: join(root, "records"),
    worktreesRoot: join(root, "worktrees"),
    excludedPaths: ["Secrets/Private.txt"],
  });
  const checkpoint = await manager.prepare("sess_sec");
  await assert.rejects(
    manager.previewRestore({ checkpointId: checkpoint.id, paths: [".GIT/config"] }),
    /Git metadata cannot be restored/u,
  );
  await assert.rejects(
    manager.previewRestore({ checkpointId: checkpoint.id, paths: ["nested/.Git/hooks/pre-commit"] }),
    /Git metadata cannot be restored/u,
  );
  if (process.platform === "win32" || process.platform === "darwin") {
    await assert.rejects(
      manager.previewRestore({ checkpointId: checkpoint.id, paths: ["secrets/private.txt"] }),
      /Excluded files cannot be restored/u,
    );
  }
});

test("XAPP-1: ProjectGitWorkspace strips secret env vars from child git processes while tolerating ambient EDITOR/PAGER", async (t) => {
  const root = await createTestDirectory(t, "may/git-workspace-env");
  const workspace = join(root, "repo");
  await mkdir(workspace);
  const git = simpleGit({ baseDir: workspace, maxConcurrentProcesses: 1 });
  await git.init();
  await git.addConfig("user.name", "May test");
  await git.addConfig("user.email", "may-test@example.invalid");
  await git.addConfig("core.autocrlf", "false");
  await git.addConfig("commit.gpgsign", "false");

  const captureFile = join(root, "hook-env.txt").replaceAll("\\", "/");
  const hookPath = join(workspace, ".git", "hooks", "pre-commit");
  await writeFile(
    hookPath,
    `#!/bin/sh\nprintf '%s|%s|%s|%s|%s|%s|%s' "$MAY_TEST_API_KEY" "$MAY_TEST_TOKEN" "$MAY_TEST_SECRET" "$MAY_TEST_PASSWORD" "$MAY_TEST_CREDENTIAL" "$MAY_TEST_APIKEY" "$MAY_TEST_SAFE_VAR" > "${captureFile}"\nexit 1\n`,
    { mode: 0o755 },
  );
  await writeFile(join(workspace, "a.txt"), "hello\n");

  const overrides = {
    MAY_TEST_API_KEY: "sk-leak-1",
    MAY_TEST_TOKEN: "tok-leak-2",
    MAY_TEST_SECRET: "sec-leak-3",
    MAY_TEST_PASSWORD: "pwd-leak-4",
    MAY_TEST_CREDENTIAL: "cred-leak-5",
    MAY_TEST_APIKEY: "key-leak-6",
    MAY_TEST_SAFE_VAR: "safe-ok",
    EDITOR: "vim",
    PAGER: "less",
  };
  const previous = new Map();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const manager = await ProjectGitWorkspace.open({
    workspace,
    dataRoot: join(root, "records"),
    worktreesRoot: join(root, "worktrees"),
  });
  await assert.rejects(manager.prepare("sess_env"), GitCheckpointError);

  const captured = await readFile(join(root, "hook-env.txt"), "utf8");
  assert.equal(captured, "||||||safe-ok");
});

test("CORE-11: AgentWorkspace.close is idempotent, finishes cleanup on error, and avoids run-record race", async () => {
  const store = new InMemorySessionStore();
  const catalog = new InMemorySessionCatalog();
  const closeGate = Promise.withResolvers();
  let closeCalls = 0;
  let runReject;
  let eventsDone;
  const eventsEnd = new Promise((resolve) => {
    eventsDone = resolve;
  });

  const createApp = (sessionId, opts = {}) => ({
    sessionId,
    isRunning: false,
    events: (async function* () {
      await eventsEnd;
    })(),
    async history() {
      return [{ sessionId, seq: 1, timestamp: 1, type: "session.created" }];
    },
    async submit() {
      const result = new Promise((_resolve, reject) => {
        runReject = reject;
      });
      return { id: "run_1", events: (async function* () {})(), result, cancel() {} };
    },
    async retry() {
      throw new Error("unused");
    },
    listRecoveries: () => [],
    cancel: () => false,
    resolveApproval: async () => false,
    async close() {
      closeCalls += 1;
      eventsDone();
      if (opts.waitGate) await closeGate.promise;
      if (opts.throwOnClose) throw new Error(opts.throwOnClose);
      runReject?.(new Error("cancelled on close"));
    },
  });

  const workspace = await AgentWorkspace.open({
    workspace: "/tmp/ws-core11",
    store,
    catalog,
    openApplication: async () => createApp("s1", { waitGate: true, throwOnClose: "app close boom" }),
  });

  const run = await workspace.submit({ input: "hi" });
  const firstClose = workspace.close();
  const secondClose = workspace.close();
  let secondSettled = false;
  void secondClose.then(
    () => {
      secondSettled = true;
    },
    () => {
      secondSettled = true;
    },
  );
  await Promise.resolve();
  assert.equal(secondSettled, false, "concurrent close() must await in-flight close");

  closeGate.resolve();
  runReject(new Error("cancelled on close"));
  await assert.rejects(firstClose, /app close boom/u);
  await assert.rejects(secondClose, /app close boom/u);
  assert.equal(closeCalls, 1);
  await assert.rejects(run.result, /cancelled on close/u);

  const iterator = workspace.events[Symbol.asyncIterator]();
  const firstEvent = await iterator.next();
  assert.equal(firstEvent.value.type, "session.changed");
  assert.equal((await iterator.next()).done, true, "eventQueue must be closed even if application.close threw");
});

test("CORE-11: failed transitionApplication marks workspace unavailable and surfaces AggregateError if both closes fail", async () => {
  const store = new InMemorySessionStore();
  const catalog = new InMemorySessionCatalog();
  const makeApp = (sessionId, closeError) => ({
    sessionId,
    isRunning: false,
    events: (async function* () {})(),
    async history() {
      return [{ sessionId, seq: 1, timestamp: 1, type: "session.created" }];
    },
    async submit() {
      throw new Error("should not be called");
    },
    async retry() {
      throw new Error("unused");
    },
    listRecoveries: () => [],
    cancel: () => false,
    resolveApproval: async () => false,
    async close() {
      if (closeError) throw new Error(closeError);
    },
  });

  const workspace = await AgentWorkspace.open({
    workspace: "/tmp/ws-transition",
    store,
    catalog,
    openApplication: async () => makeApp("s1", "previous close failed"),
  });

  await assert.rejects(
    workspace.transitionApplication(() => makeApp("s1", "replacement close failed")),
    (error) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors.length, 2);
      return true;
    },
  );
  await assert.rejects(
    workspace.submit({ input: "after broken transition" }),
    /unavailable after a failed application transition/u,
  );
});

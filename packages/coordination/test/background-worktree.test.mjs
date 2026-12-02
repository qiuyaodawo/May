import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import {
  CoordinationRuntime,
  InMemoryCoordinationStore,
  WorktreeTaskWorkspaceManager,
  createStreamConcurrencyLimiter,
} from "../dist/index.js";

const exec = promisify(execFile);

test("background delegation runs after its parent finishes with a single execution slot", async (t) => {
  const seen = [];
  const worker = {
    version: "v1",
    async execute({ task }, context) {
      seen.push(task.id);
      if (task.id === "parent") {
        const child = { id: "child", agent: "worker", input: "Perform independently" };
        const receipt = await context.delegate("background-test", [child], { background: true });
        assert.deepEqual(receipt.taskIds, ["child"]);
        assert.equal((await context.checkDelegatedTask("child")).status, "queued");
      }
      return { text: task.id };
    },
    recover: () => Promise.resolve({ status: "not-started" }),
  };
  const runtime = await CoordinationRuntime.create({
    id: "background-test",
    store: new InMemoryCoordinationStore(),
    agents: { worker },
    policy: { version: "v1", authorize: () => true, authorizeDelegation: () => true },
    tasks: [{ id: "parent", agent: "worker", input: "Create an independent task" }],
    limits: { maxConcurrent: 1 },
  });
  t.after(() => runtime.close());
  const { tasks } = await runtime.wait();
  assert.deepEqual(seen, ["parent", "child"]);
  assert.deepEqual(
    tasks.map(({ status, turn }) => [status, turn]),
    [
      ["completed", 0],
      ["completed", 0],
    ],
  );
});

test("shared stream limiter cancels a queued request and grants the next request", async () => {
  const limiter = createStreamConcurrencyLimiter(1);
  const owner = new AbortController();
  const first = await limiter.acquire(owner.signal);
  const waiting = new AbortController();
  const cancelled = limiter.acquire(waiting.signal);
  const next = limiter.acquire(owner.signal);
  const reason = new Error("Cancelled while queued");
  waiting.abort(reason);
  await assert.rejects(cancelled, reason);
  first();
  const release = await next;
  release();
});

test("running children accept steering through the coordinator's scoped capability", async (t) => {
  const events = new EventEmitter();
  const worker = {
    version: "v1",
    async execute({ task }, context) {
      if (task.id === "child") {
        const message = once(events, "instruction", { signal: context.signal });
        events.emit("ready");
        const [text] = await message;
        return { text };
      }
      const ready = once(events, "ready", { signal: context.signal });
      await context.delegate("begin", [{ id: "child", agent: "worker", input: "Await guidance" }], {
        background: true,
      });
      await ready;
      assert.equal((await context.checkDelegatedTask("child")).status, "running");
      await assert.rejects(context.steerDelegatedTask("denied", "child", "Denied"), /authorization denied/u);
      const receipt = await context.steerDelegatedTask("selected", "child", "Process the selected item");
      assert.equal(receipt.accepted, true);
      return { text: "Guided the child" };
    },
    recover: () => Promise.resolve({ status: "not-started" }),
    steer(execution, _inputId, text) {
      return Promise.resolve(execution.task.id === "child" && events.emit("instruction", text));
    },
  };
  const runtime = await CoordinationRuntime.create({
    id: "background-steering",
    store: new InMemoryCoordinationStore(),
    agents: { worker },
    policy: {
      version: "v1",
      authorize: () => true,
      authorizeDelegation: () => true,
      authorizeSteering: (_parent, _child, input) => input.startsWith("Process "),
    },
    tasks: [{ id: "parent", agent: "worker", input: "Guide a child" }],
    limits: { maxConcurrent: 2, maxDurationMs: 5000 },
  });
  t.after(() => runtime.close());
  const { tasks } = await runtime.wait();
  assert.deepEqual(
    tasks.map((task) => task.status),
    ["completed", "completed"],
    JSON.stringify(tasks),
  );
  assert.equal(tasks.find((task) => task.id === "child").output.text, "Process the selected item");
});

test("Git worktree captures a patch and retains the task branch after a merge conflict", async (t) => {
  const managers = [];
  t.after(async () => {
    await Promise.all(managers.map((manager) => manager.close()));
  });
  const root = await createTestDirectory(t, "task-worktree");
  const source = join(root, "source");
  await mkdir(source);
  async function git(...args) {
    return (
      await exec("git", ["-c", "user.name=May Test", "-c", "user.email=test@localhost", ...args], { cwd: source })
    ).stdout.trim();
  }
  async function revision(text, parent) {
    await writeFile(join(source, "file.txt"), `${text}\n`);
    await git("add", "--", "file.txt");
    const tree = await git("write-tree");
    return git("commit-tree", tree, "-m", text, ...(parent === undefined ? [] : ["-p", parent]));
  }
  await git("init", "-b", "main");
  await git("config", "core.autocrlf", "false");
  const base = await revision("original");
  await git("update-ref", "refs/heads/main", base);
  const manager = await WorktreeTaskWorkspaceManager.open({ sourceDirectory: source, directory: join(root, "state") });
  managers.push(manager);
  const workspace = await manager.prepare("isolated");
  await writeFile(join(workspace.directory, "file.txt"), "task change\n");
  await writeFile(join(workspace.directory, "new.txt"), "new file\n");
  assert.equal(await readFile(join(source, "file.txt"), "utf8"), "original\n");
  const capture = await manager.collect("isolated");
  assert.match(capture.patch, /\+task change/u);
  assert.match(capture.patch, /\+new file/u);
  assert.equal((await manager.previewMerge("isolated")).status, "clean");
  const target = await revision("source change", base);
  await git("update-ref", "refs/heads/main", target);
  const preview = await manager.previewMerge("isolated");
  assert.equal(preview.status, "conflict");
  assert.equal(preview.rescueBranch, capture.branch);
  assert.equal(await git("rev-parse", capture.branch), capture.commit);
  assert.equal(await readFile(join(source, "file.txt"), "utf8"), "source change\n");
  await manager.remove("isolated");
  await manager.close();
  const reopened = await WorktreeTaskWorkspaceManager.open({ sourceDirectory: source, directory: join(root, "state") });
  managers.push(reopened);
  assert.equal(reopened.base, base);
  const rescued = await reopened.prepare("isolated");
  assert.equal(await readFile(join(rescued.directory, "file.txt"), "utf8"), "task change\n");
  await reopened.remove("isolated");
});

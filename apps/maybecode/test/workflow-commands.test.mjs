import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createTestDirectory } from "@sortedyuan/test-support";
import { parseMaybeCodeArgs } from "../dist/args.js";
import { discoverCustomCommands, expandCustomCommand } from "../dist/custom-commands.js";
import { FollowUpQueue } from "../dist/follow-up-queue.js";
import { createHeadlessWorktree } from "../dist/headless-worktree.js";
import { enforcePlanTool } from "../dist/policy.js";
import { exportSessionTranscript } from "../dist/session-export.js";

const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
const git = promisify(execFile);

test("headless parses stdin, JSONL, resumption, and worktree options", () => {
  const command = parseMaybeCodeArgs([
    "--print",
    "-",
    "--format",
    "json",
    "--workspace",
    "project",
    "-c",
    "--max-steps",
    "2",
  ]);
  assert.deepEqual(command, {
    type: "run",
    prompt: "-",
    format: "json",
    workspace: "project",
    autoResume: true,
    permissionMode: "default",
    maxSteps: 2,
  });
  assert.deepEqual(parseMaybeCodeArgs(["run", "--worktree", "--", "prompt"]).worktree, true);
  assert.throws(() => parseMaybeCodeArgs(["run", "-c", "-r", "id"]), /cannot be combined/u);
  assert.throws(() => parseMaybeCodeArgs(["-p", "--format", "json"]), /requires a value/u);
});

test("headless exits on a config error when a parent leaves unused stdin open", async (t) => {
  const workspace = await createTestDirectory(t, "headless-stdio");
  const child = spawn(
    process.execPath,
    [bin, "run", "--config", join(workspace, "missing.json"), "--format", "json", "hello"],
    { cwd: workspace },
  );
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await exited;
  });
  const frames = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const frame = JSON.parse((await frames.next()).value);
  assert.equal(frame.type, "error");
  assert.match(frame.error.message, /missing\.json/u);
  assert.deepEqual(await exited, [2, null]);
  assert.equal((await frames.next()).done, true);
});

test("a headless worktree has an independent checkout at the workspace subdirectory", async (t) => {
  const folder = await createTestDirectory(t, "headless-git");
  const repository = join(folder, "repo");
  const workspace = join(repository, "working");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "file.txt"), "committed");
  const run = (...args) => git("git", args, { cwd: repository });
  await run("init");
  await run("add", ".");
  await run("-c", "user.name=May Test", "-c", "user.email=may-test@example.invalid", "commit", "-m", "Initial fixture");
  await writeFile(join(workspace, "file.txt"), "working copy");
  const isolated = await createHeadlessWorktree(workspace, "isolated", new AbortController().signal);
  assert.equal(await readFile(join(isolated, "file.txt"), "utf8"), "committed");
  assert.equal(await readFile(join(workspace, "file.txt"), "utf8"), "working copy");
});

test("ACP writes only JSON-RPC frames, negotiates version, and shuts down on stdin EOF", async (t) => {
  const workspace = await createTestDirectory(t, "acp-stdio");
  const child = spawn(process.execPath, [bin, "acp", "--workspace", workspace], { cwd: workspace });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await exited;
  });
  const lines = createInterface({ input: child.stdout });
  const frames = lines[Symbol.asyncIterator]();
  const request = (id, method, params) =>
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  child.stdin.write("{\n");
  assert.equal(JSON.parse((await frames.next()).value).error.code, -32700);
  request(1, "initialize", { protocolVersion: 1 });
  const initialized = JSON.parse((await frames.next()).value);
  assert.equal(initialized.jsonrpc, "2.0");
  assert.equal(initialized.id, 1);
  assert.equal(initialized.result.protocolVersion, 1);
  assert.equal(initialized.result.agentCapabilities.loadSession, true);
  request(2, "session/list", { cwd: workspace });
  assert.deepEqual(JSON.parse((await frames.next()).value), { jsonrpc: "2.0", id: 2, result: { sessions: [] } });
  request(3, "unknown", {});
  assert.equal(JSON.parse((await frames.next()).value).error.code, -32601);
  child.stdin.end();
  assert.deepEqual(await exited, [0, null]);
  assert.equal((await frames.next()).done, true);
});

test("plan mode blocks shell and writes outside the designated canonical path", async (t) => {
  const workspace = await createTestDirectory(t, "plan-policy");
  const path = ".may/plans/session.md";
  await enforcePlanTool(workspace, path, "read", { path: "README.md" });
  await enforcePlanTool(workspace, path, "write", { path });
  await assert.rejects(enforcePlanTool(workspace, path, "shell", { command: "echo hello" }), /\/mode build/u);
  await assert.rejects(enforcePlanTool(workspace, path, "edit", { path: ".may/plans/other.md" }), /\/plan exit/u);
  await mkdir(join(workspace, ".may"));
  const elsewhere = join(workspace, "elsewhere");
  await mkdir(elsewhere);
  await symlink(elsewhere, join(workspace, ".may", "plans"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(enforcePlanTool(workspace, path, "write", { path }), /\/mode build/u);
});

test("custom commands prefer project YAML and expand arguments and workspace files", async (t) => {
  const project = await createTestDirectory(t, "project-commands");
  const user = await createTestDirectory(t, "user-commands");
  const directory = join(".may", "commands", "git");
  await Promise.all([
    mkdir(join(project, directory), { recursive: true }),
    mkdir(join(user, directory), { recursive: true }),
  ]);
  await writeFile(join(user, directory, "pr.md"), "User command");
  await writeFile(
    join(project, directory, "pr.md"),
    [
      "---",
      "description: |-",
      "  Review the changes",
      "mode: plan",
      "---",
      "All: $ARGUMENTS",
      "First: $1",
      "@inputs/notes.txt",
      "```",
      "@missing.txt",
      "```",
      "",
    ].join("\n"),
  );
  await mkdir(join(project, "inputs"));
  await writeFile(join(project, "inputs", "notes.txt"), "Read @inputs/detail.txt");
  await writeFile(join(project, "inputs", "detail.txt"), "detail");
  await writeFile(join(project, ".may", "commands", "help.md"), "---\ninvalid frontmatter");
  const [command] = await discoverCustomCommands(project, user, (name) => name === "/help");
  assert.equal(command.name, "/git:pr");
  assert.equal(command.description, "Review the changes");
  assert.equal(command.mode, "plan");
  assert.match(
    await expandCustomCommand(command, '"your changes" @missing', project),
    /All: "your changes" @missing\nFirst: your changes\nRead detail\n```\n@missing.txt/u,
  );
  await assert.rejects(
    expandCustomCommand({ ...command, prompt: "@../private.txt" }, "", project),
    /workspace-relative/u,
  );
});

test("follow-up queue preserves insertion order when an item is cancelled", () => {
  const queue = new FollowUpQueue();
  const first = queue.enqueue("first");
  const second = queue.enqueue("second");
  const third = queue.enqueue("third");
  assert.equal(queue.cancel(second.id), true);
  assert.deepEqual(queue.list(), [first, third]);
  assert.equal(queue.cancel(), true);
  assert.deepEqual(queue.list(), [third]);
  queue.clear();
  assert.deepEqual(queue.list(), []);
});

test("sanitized export retains turn information and hashes all tool and message bodies", async (t) => {
  const workspace = await createTestDirectory(t, "session-export");
  const location = join(workspace, "file.txt");
  const sessionId = "test-session";
  const secret = "TEST_CREDENTIAL_SENTINEL";
  const base = { sessionId, timestamp: 1700000000000 };
  const history = [
    { ...base, seq: 1, type: "session.created", metadata: { workspace } },
    { ...base, seq: 2, type: "input.submitted", message: { role: "user", content: [{ type: "text", text: secret }] } },
    {
      ...base,
      seq: 3,
      type: "tool.completed",
      runId: "run-1",
      step: 1,
      call: { id: "tool-1", name: "read", input: location },
      output: secret,
    },
  ];
  const path = await exportSessionTranscript({ workspace, sessionId, history, format: "json", sanitize: true });
  const text = await readFile(path, "utf8");
  assert.doesNotMatch(text, /TEST_CREDENTIAL_SENTINEL|file\.txt/u);
  assert.match(text, /\[redacted:tool-output:[a-f0-9]{8}\]/u);
  const { events } = JSON.parse(text);
  assert.equal(events[1].message.role, "user");
  assert.equal(events[2].call.name, "read");
  assert.equal(events[2].timestamp, base.timestamp);
  await assert.rejects(
    exportSessionTranscript({ workspace, sessionId, history, outputPath: "../outside.md" }),
    /workspace-relative/u,
  );
});

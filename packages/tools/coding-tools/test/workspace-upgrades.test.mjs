import assert from "node:assert/strict";
import { link, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import {
  createApplyPatchTool,
  createDeleteTool,
  createEditTool,
  createMoveTool,
  createQuestionTool,
  createReadTool,
  createTodoTool,
  scanShellCommand,
} from "../dist/index.js";
import { assertErrorCode, executeTool } from "./helpers.mjs";

test("large read windows preserve line counts and support hash anchors", async (t) => {
  const cwd = await createTestDirectory(t, "read-window");
  const file = join(cwd, "today.log");
  await writeFile(file, `${"a".repeat(65535)}\r\nSecond\rThird\n`);
  const tool = createReadTool({ cwd, maxBytes: 24, allowDirectories: true });
  const window = await executeTool(tool, {
    path: "today.log",
    offset: 2,
    limit: 2,
    includeFileHash: true,
    includeLineNumbers: true,
  });
  assert.equal(window.content, "2: Second\r3: Third");
  assert.equal(window.totalLines, 4);
  assert.match(window.fileHash, /^\[today\.log#[A-F0-9]{4}\]$/u);
  assert.equal((await executeTool(tool, { path: window.fileHash, offset: 3 })).content, "Third\n");
  await assert.rejects(executeTool(tool, { path: "todai.log" }), /Did you mean "today\.log"/u);
  assert.equal((await executeTool(tool, { path: "." })).content, "today.log");
  await writeFile(file, "changed\n");
  await assert.rejects(executeTool(tool, { path: window.fileHash }), assertErrorCode("CODING_TOOL_READ_STALE"));
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/0r0AAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(join(cwd, "pixel.png"), png);
  const imageTool = createReadTool({ cwd, detectImages: true });
  assert.deepEqual((await executeTool(imageTool, { path: "pixel.png" })).image, {
    bytes: png.length,
    mediaType: "image/png",
  });
});

test("edit batches use progressive matching and preserve the unchanged region", async (t) => {
  const cwd = await createTestDirectory(t, "edit-batch");
  const file = join(cwd, "file.txt");
  const tool = createEditTool({ cwd });
  await writeFile(file, "keep\r\n‘one’ \nnext\r\nnext\nfinish");
  const batch = {
    path: "file.txt",
    edits: [
      { oldText: "keep\n'one'\n", newText: "keep\ntwo\n" },
      { oldText: "next", newText: "other", replaceAll: true },
    ],
  };
  await assert.rejects(
    executeTool(tool, { ...batch, edits: [...batch.edits, { oldText: "missing", newText: "other" }] }),
    /newText is already present/u,
  );
  assert.match(await readFile(file, "utf8"), /‘one’/u);
  assert.equal((await executeTool(tool, batch)).replacements, 3);
  assert.equal(await readFile(file, "utf8"), "keep\r\ntwo\nother\r\nother\nfinish");
});

test("workspace patch validates all hunks before writing and confines target paths", async (t) => {
  const cwd = await createTestDirectory(t, "apply-patch");
  const existing = join(cwd, "same.txt");
  const added = join(cwd, "nested", "new.txt");
  await writeFile(existing, "original\n");
  const tool = createApplyPatchTool({ cwd });
  const modify = "--- a/same.txt\n+++ b/same.txt\n@@ -1 +1 @@\n-original\n+updated\n";
  const create = "--- /dev/null\n+++ b/nested/new.txt\n@@ -0,0 +1 @@\n+new\n";
  const invalid = "--- a/missing.txt\n+++ b/missing.txt\n@@ -1 +1 @@\n-missing\n+broken\n";
  await assert.rejects(executeTool(tool, { patch: modify + invalid }));
  assert.equal(await readFile(existing, "utf8"), "original\n");
  assert.deepEqual((await executeTool(tool, { patch: modify + create })).files, [
    { path: "same.txt", kind: "modified" },
    { path: "nested/new.txt", kind: "added" },
  ]);
  assert.equal(await readFile(existing, "utf8"), "updated\n");
  assert.equal(await readFile(added, "utf8"), "new\n");
  const move = createMoveTool({ cwd });
  await executeTool(move, { from: "same.txt", to: "SAME.txt" });
  assert.equal(await readFile(join(cwd, "SAME.txt"), "utf8"), "updated\n");
  const hardLink = join(cwd, "linked.txt");
  await link(added, hardLink);
  const deleteTool = createDeleteTool({ cwd });
  await assert.rejects(executeTool(deleteTool, { path: "linked.txt" }), assertErrorCode("CODING_TOOL_UNSAFE_PATH"));
  await executeTool(deleteTool, { path: "SAME.txt" });
  await assert.rejects(readFile(join(cwd, "SAME.txt")));
});

test("question and todo use the supplied host interaction and per-session state", async () => {
  const question = createQuestionTool({
    ask: (questions) => Promise.resolve(questions.map(({ id, options }) => ({ id, selected: options }))),
  });
  const answers = await executeTool(question, {
    questions: [{ id: "focus", text: "Choose topics", options: ["LSP", "Tools"], multiple: true }],
  });
  assert.deepEqual(answers[0].selected, ["LSP", "Tools"]);
  const todo = createTodoTool();
  await executeTool(todo, {
    action: "replace",
    items: [{ id: "test", content: "Run tests", status: "pending", priority: "high" }],
  });
  await executeTool(todo, { action: "update", items: [{ id: "test", status: "completed" }] });
  assert.equal((await executeTool(todo, { action: "list" }))[0].status, "completed");
});

test("shell scanning separates literal commands from shell-evaluated expressions", () => {
  const scan = scanShellCommand("cd 'src directory' && git status | tee status.log; npm run test > result.log", "bash");
  assert.equal(scan.unverifiable, false);
  assert.equal(scan.commands[0].directoryTarget, "src directory");
  assert.deepEqual(
    scan.commands.map(({ permissionPrefix }) => permissionPrefix),
    ["cd *", "git status *", "tee *", "npm run *"],
  );
  assert.deepEqual(scan.commands[3].redirections, [{ operator: ">", target: "result.log" }]);
  assert.ok(scanShellCommand("Set-Location $env:HOME", "powershell").unverifiable);
  assert.deepEqual(scanShellCommand("git -C src reset --hard HEAD", "bash").destructiveGit, ["git reset --hard"]);
});

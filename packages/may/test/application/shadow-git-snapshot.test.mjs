import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { openShadowGitSnapshotStore } from "@sortedyuan/may/application/git-workspace";
import { createTestDirectory } from "@sortedyuan/test-support";

const execute = promisify(execFile);

test("shadow captures and reversible restores preserve the source index and exclude ignored and sensitive files", async (t) => {
  const root = await createTestDirectory(t, "shadow-git");
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const git = (...args) => execute("git", args, { cwd: workspace });
  await git("init", "--quiet");
  const write = (file, content) => writeFile(join(workspace, file), content);
  await write("tracked.txt", "first\r\n");
  await write("ignored.txt", "ignored");
  await write("oversized.txt", "x".repeat(256));
  await write(".gitignore", "ignored.txt\n");
  await write(".env", "SUPER_SECRET");
  await git("add", "tracked.txt", ".env");
  const index = await readFile(join(workspace, ".git", "index"));
  const store = await openShadowGitSnapshotStore({
    workspace,
    storageDirectory: join(root, "shadow"),
    maxUntrackedFileBytes: 128,
  });
  const [first, simultaneous] = await Promise.all([store.capture(), store.capture()]);
  assert.match(first, /^[a-f0-9]{40}$/u);
  assert.equal(first, simultaneous);
  await write("tracked.txt", "second\r\n");
  await write("new.txt", "new\n");
  await write(".env", "NEW_SECRET");
  await write("ignored.txt", "new ignored");
  await write("oversized.txt", "y".repeat(256));
  const patch = await store.diff(first);
  assert.match(patch, /tracked\.txt/u);
  assert.match(patch, /new\.txt/u);
  assert.doesNotMatch(patch, /ignored\.txt|oversized\.txt|SUPER_SECRET|NEW_SECRET/u);
  const staged = await store.stageRevert(first);
  assert.deepEqual(staged.paths, ["new.txt", "tracked.txt"]);
  assert.equal(await readFile(join(workspace, "tracked.txt"), "utf8"), "first\r\n");
  await assert.rejects(readFile(join(workspace, "new.txt")), { code: "ENOENT" });
  await write("tracked.txt", "manually edited while staged");
  await assert.rejects(store.clearRevert(staged), /changed after shadow capture/u);
  assert.equal(await readFile(join(workspace, "tracked.txt"), "utf8"), "manually edited while staged");
  await assert.rejects(readFile(join(workspace, "new.txt")), { code: "ENOENT" });
  await write("tracked.txt", "first\r\n");
  await store.clearRevert(staged);
  assert.equal(await readFile(join(workspace, "tracked.txt"), "utf8"), "second\r\n");
  assert.equal(await readFile(join(workspace, "new.txt"), "utf8"), "new\n");
  const committed = await store.stageRevert(first, ["tracked.txt"]);
  await store.commitRevert(committed);
  await assert.rejects(store.clearRevert(committed), /not active/u);
  assert.equal(await readFile(join(workspace, "tracked.txt"), "utf8"), "first\r\n");
  assert.equal(await readFile(join(workspace, "new.txt"), "utf8"), "new\n");
  assert.equal(await readFile(join(workspace, ".env"), "utf8"), "NEW_SECRET");
  assert.deepEqual(await readFile(join(workspace, ".git", "index")), index);
});

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import {
  ComposerAttachmentBar,
  ComposerAttachmentManager,
  Editor,
  EditorHistory,
  FileMentionIndex,
  detectComposerShellMode,
  detectLocalImagePaths,
  extractActiveFileMention,
  isSensitiveHistoryEntry,
  parseFileMentionToken,
} from "../dist/index.js";
import { keyStroke } from "@sortedyuan/tui/keybindings";

test("folds large pastes into atomic chips, expands on adjacent re-paste, and deletes atomically", () => {
  const editor = new Editor();
  editor.setFocused(true);
  const payload = "line one\nline two\nline three\nline four";

  editor.handleKey(keyStroke("paste", { text: payload }));
  assert.equal(editor.value, payload);
  assert.equal(editor.foldedPastes.length, 1);
  const collapsedRender = editor.render({ width: 60, height: 4 }).lines.join("\n");
  assert.match(collapsedRender, /\[Pasted ~4 lines\]/u);

  // Re-pasting identical text immediately adjacent expands full text inline.
  editor.handleKey(keyStroke("paste", { text: payload }));
  assert.equal(editor.foldedPastes.length, 0);
  assert.equal(editor.value, payload);
  const expandedRender = editor.render({ width: 60, height: 6 }).lines.join("\n");
  assert.match(expandedRender, /line four/u);

  // Fresh large single-line paste (> 150 chars) folds and deletes atomically with one backspace.
  editor.setValue("prefix ");
  const longText = "a".repeat(160);
  editor.handleKey(keyStroke("paste", { text: longText }));
  assert.equal(editor.foldedPastes.length, 1);
  assert.equal(editor.value, `prefix ${longText}`);
  editor.handleKey(keyStroke("backspace"));
  assert.equal(editor.foldedPastes.length, 0);
  assert.equal(editor.value, "prefix ");
});

test("indexes workspace files respecting .gitignore, fuzzy matches, boosts frecency, and parses line ranges", async (t) => {
  const root = await createTestDirectory(t, "file-mentions");
  await writeFile(join(root, ".gitignore"), "*.log\nignored-dir/\n", "utf8");
  await mkdir(join(root, "src", "ui"), { recursive: true });
  await mkdir(join(root, "node_modules", "pkg"), { recursive: true });
  await mkdir(join(root, "ignored-dir"), { recursive: true });
  await writeFile(join(root, "src", "index.ts"), "export {};\n", "utf8");
  await writeFile(join(root, "src", "ui", "editor.ts"), "export {};\n", "utf8");
  await writeFile(join(root, "src", "ui", "editor-layout.ts"), "export {};\n", "utf8");
  await writeFile(join(root, "debug.log"), "secret\n", "utf8");
  await writeFile(join(root, "ignored-dir", "hidden.ts"), "export {};\n", "utf8");
  await writeFile(join(root, "node_modules", "pkg", "index.js"), "export {};\n", "utf8");

  let clock = 1_000_000;
  const index = new FileMentionIndex({ workspace: root, now: () => clock });
  const files = await index.refresh();
  assert.deepEqual(files, [".gitignore", "src/index.ts", "src/ui/editor-layout.ts", "src/ui/editor.ts"]);

  const initial = index.search("ed");
  assert.equal(initial[0].path, "src/ui/editor.ts");

  index.recordSelection("src/ui/editor-layout.ts", clock);
  index.recordSelection("src/ui/editor-layout.ts", clock + 10);
  const boosted = index.search("ed");
  assert.equal(boosted[0].path, "src/ui/editor-layout.ts");
  assert.ok(boosted[0].frecency > 0);

  assert.deepEqual(parseFileMentionToken("@src/ui/editor.ts#10-25"), {
    raw: "@src/ui/editor.ts#10-25",
    path: "src/ui/editor.ts",
    range: { startLine: 10, endLine: 25 },
  });
  assert.deepEqual(parseFileMentionToken("@src/index.ts#42"), {
    raw: "@src/index.ts#42",
    path: "src/index.ts",
    range: { startLine: 42, endLine: 42 },
  });
  assert.deepEqual(extractActiveFileMention("check @src/ed#5-9"), {
    start: 6,
    end: 17,
    query: "src/ed",
    rangeSuffix: "#5-9",
  });
  assert.equal(extractActiveFileMention("email user@example.com"), undefined);
});

test("persists EditorHistory to JSONL while skipping sensitive commands", async (t) => {
  const dir = await createTestDirectory(t, "editor-history");
  const filePath = join(dir, "history.jsonl");

  const first = new EditorHistory({ filePath, maximumEntries: 10 });
  first.record("git status");
  first.record("/login my-secret");
  first.record("curl --token abc123 https://example.com");
  first.record("may --api-key sk-1234567890abcdef1234");
  first.record("explain src/index.ts");
  await first.flush();

  assert.deepEqual(first.values, ["git status", "explain src/index.ts"]);
  assert.equal(isSensitiveHistoryEntry("/login"), true);
  assert.equal(isSensitiveHistoryEntry("run tests"), false);

  const reloaded = new EditorHistory({ filePath, maximumEntries: 10 });
  assert.deepEqual(reloaded.values, ["git status", "explain src/index.ts"]);
  assert.equal(reloaded.previous("draft"), "explain src/index.ts");
  assert.equal(reloaded.previous("draft"), "git status");
});

test("detects local image pastes, renders attachment chips, and identifies ! / !! shell prefixes", () => {
  assert.deepEqual(detectLocalImagePaths('"/tmp/screenshot.png" ./diagram.webp'), [
    "/tmp/screenshot.png",
    "./diagram.webp",
  ]);
  assert.deepEqual(detectLocalImagePaths("https://example.com/pic.png"), []);
  assert.deepEqual(detectLocalImagePaths("just regular text"), []);

  const manager = new ComposerAttachmentManager();
  const added = manager.addFromPaste("/tmp/photo.jpg");
  assert.equal(added.length, 1);
  assert.equal(manager.count, 1);

  const bar = new ComposerAttachmentBar(manager.list, { shellMode: "shell-no-context" })
    .render({ width: 80, height: 1 })
    .lines.join("\n");
  assert.match(bar, /!! SHELL \(no context\)/u);
  assert.match(bar, /\[img: photo\.jpg ×\]/u);

  assert.equal(detectComposerShellMode("!ls -la"), "shell");
  assert.equal(detectComposerShellMode("!!env"), "shell-no-context");
  assert.equal(detectComposerShellMode("hello"), "none");
});

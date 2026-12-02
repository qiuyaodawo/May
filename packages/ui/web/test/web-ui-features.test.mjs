import assert from "node:assert/strict";
import test from "node:test";
import {
  createDiffCommentStore,
  createNotificationCoordinator,
  detectLanguageFromPath,
  exportSessionToMarkdown,
  exportSessionToSanitizedJson,
  extractFileMentionQuery,
  formatDiffCommentsForPrompt,
  formatExplorationGroupSummary,
  groupExplorationBlocks,
  healStreamingMarkdown,
  isExplorationToolBlock,
  sanitizeExportText,
  tokenizeCode,
} from "../dist/index.js";

test("healStreamingMarkdown closes incomplete fences, emphasis, inline code, and partial links", () => {
  assert.equal(healStreamingMarkdown("```ts\nconst x = 1;"), "```ts\nconst x = 1;\n```");
  assert.equal(healStreamingMarkdown("Hello **world"), "Hello **world**");
  assert.equal(healStreamingMarkdown("Try `npm test"), "Try `npm test`");
  assert.equal(healStreamingMarkdown("Strike ~~old"), "Strike ~~old~~");
  assert.equal(healStreamingMarkdown("See [May docs](https://example.com/par"), "See May docs");
  assert.equal(healStreamingMarkdown("Complete **bold** text."), "Complete **bold** text.");
});

test("tokenizeCode and detectLanguageFromPath support major languages and diff", () => {
  assert.equal(detectLanguageFromPath("src/app/index.tsx"), "tsx");
  assert.equal(detectLanguageFromPath("main.rs"), "rust");
  assert.equal(detectLanguageFromPath("schema.sql"), "sql");

  const tsTokens = tokenizeCode('const n = 42; // hi\nconst s = "ok";', "ts");
  assert.equal(
    tsTokens.some((tok) => tok.kind === "keyword" && tok.text === "const"),
    true,
  );
  assert.equal(
    tsTokens.some((tok) => tok.kind === "number" && tok.text === "42"),
    true,
  );
  assert.equal(
    tsTokens.some((tok) => tok.kind === "comment"),
    true,
  );
  assert.equal(
    tsTokens.some((tok) => tok.kind === "string" && tok.text === '"ok"'),
    true,
  );

  const pyTokens = tokenizeCode('def run():\n  return "py" # c', "python");
  assert.equal(
    pyTokens.some((tok) => tok.kind === "keyword" && tok.text === "def"),
    true,
  );
  assert.equal(
    pyTokens.some((tok) => tok.kind === "comment"),
    true,
  );

  const diffTokens = tokenizeCode("@@ -1,2 +1,2 @@\n-old\n+new", "diff");
  assert.equal(
    diffTokens.some((tok) => tok.kind === "hunk"),
    true,
  );
  assert.equal(
    diffTokens.some((tok) => tok.kind === "del"),
    true,
  );
  assert.equal(
    diffTokens.some((tok) => tok.kind === "add"),
    true,
  );
});

test("groupExplorationBlocks folds consecutive read-only tools but NEVER hides approvals or errors", () => {
  const blocks = [
    { id: "b1", kind: "tool", title: "read", status: "completed", text: "file a" },
    { id: "b2", kind: "tool", title: "grep", status: "completed", text: "match b" },
    { id: "b3", kind: "tool", title: "read", status: "failed", text: "err", diagnostic: { message: "ENOENT" } },
    { id: "b4", kind: "tool", title: "glob", status: "completed", text: "c" },
    { id: "b5", kind: "tool", title: "fetch", status: "awaiting-approval", text: "" },
    { id: "b6", kind: "tool", title: "web_search", status: "completed", text: "d" },
    { id: "b7", kind: "tool", title: "read_file", status: "completed", text: "e" },
  ];
  const pendingApprovalIds = new Set(["b5"]);

  assert.equal(isExplorationToolBlock(blocks[0], pendingApprovalIds), true);
  assert.equal(isExplorationToolBlock(blocks[2], pendingApprovalIds), false);
  assert.equal(isExplorationToolBlock(blocks[4], pendingApprovalIds), false);

  const units = groupExplorationBlocks(blocks, pendingApprovalIds);
  assert.equal(units.length, 5);
  assert.equal(units[0]?.kind, "exploration-group");
  assert.equal(units[0]?.blocks.length, 2);
  assert.match(formatExplorationGroupSummary(units[0].blocks), /已探索 2 项/);
  assert.equal(units[1]?.kind, "single");
  assert.equal(units[1]?.block.id, "b3");
  assert.equal(units[2]?.kind, "single");
  assert.equal(units[2]?.block.id, "b4");
  assert.equal(units[3]?.kind, "single");
  assert.equal(units[3]?.block.id, "b5");
  assert.equal(units[4]?.kind, "exploration-group");
  assert.equal(units[4]?.blocks.length, 2);
});

test("diff comment store captures, formats, and commits review comments cleanly", () => {
  const store = createDiffCommentStore();
  assert.equal(store.hasComments(), false);
  const first = store.add({
    filePath: "src/server.ts",
    startLine: 12,
    endLine: 15,
    side: "new",
    excerpt: "+const limit = 256;",
    comment: "Make this configurable",
  });
  assert.equal(store.hasComments(), true);

  const formatted = formatDiffCommentsForPrompt(store.list());
  assert.match(formatted, /src\/server\.ts:L12-L15/);
  assert.match(formatted, /Make this configurable/);

  const captured = store.captureSubmission();
  assert.ok(captured);
  store.add({
    filePath: "src/client.ts",
    startLine: 5,
    endLine: 5,
    side: "old",
    excerpt: "-old()",
    comment: "Keep fallback",
  });
  captured.commit();
  assert.equal(store.list().length, 1);
  assert.notEqual(store.list()[0]?.id, first.id);
});

test("extractFileMentionQuery detects @ mentions and ignores email addresses", () => {
  assert.deepEqual(extractFileMentionQuery("check @src/app.ts", 17), {
    start: 6,
    end: 17,
    query: "src/app.ts",
  });
  assert.equal(extractFileMentionQuery("email test@example.com", 22), null);
  assert.deepEqual(extractFileMentionQuery("@", 1), { start: 0, end: 1, query: "" });
});

test("session export produces clean Markdown and sanitized JSON with secrets/paths redacted", () => {
  const snapshot = {
    version: 1,
    hostId: "host-1",
    revision: 2,
    product: { id: "maybecode", title: "MaybeCode", subtitle: "", resourceKind: "session", suggestions: [] },
    resources: [{ id: "s1", kind: "session", title: "Debug C:\\Users\\alice\\repo", status: "idle", updatedAt: 100 }],
    selectedId: "s1",
    blocks: [],
    interactions: [],
    commands: [],
    panels: [],
    choices: [],
  };
  const blocks = [
    {
      id: "u1",
      kind: "user",
      text: "Check /Users/alice/secret.env with Bearer secret_token_1234567890",
    },
    {
      id: "a1",
      kind: "assistant",
      text: "Found sk-live-1234567890abcdef in C:\\Users\\alice\\project\\config.json",
      reasoning: "private chain of thought",
      status: "completed",
    },
  ];

  const md = exportSessionToMarkdown(snapshot, blocks);
  assert.match(md, /^# Debug C:\\Users\\alice\\repo/m);
  assert.match(md, /## Assistant/);

  const sanitized = JSON.parse(exportSessionToSanitizedJson(snapshot, blocks));
  assert.equal(sanitized.sanitized, true);
  assert.equal(sanitized.blocks[1].reasoning, "[REDACTED_REASONING]");
  assert.doesNotMatch(sanitized.blocks[0].text, /secret_token_1234567890/);
  assert.doesNotMatch(sanitized.blocks[0].text, /\/Users\/alice/);
  assert.doesNotMatch(sanitized.blocks[1].text, /sk-live-1234567890abcdef/);
  assert.doesNotMatch(sanitized.blocks[1].text, /C:\\Users\\alice/);
  assert.equal(sanitizeExportText("Bearer abcdefghijklmnop"), "[REDACTED_SECRET]");
});

test("createNotificationCoordinator deduplicates events across tabs and respects focus lock", async () => {
  const store = new Map();
  const storage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, val) => {
      store.set(key, val);
    },
  };
  const delivered = [];
  const coordA = createNotificationCoordinator({
    storage,
    notify: (payload) => delivered.push({ tab: "A", payload }),
  });
  const coordB = createNotificationCoordinator({
    storage,
    notify: (payload) => delivered.push({ tab: "B", payload }),
  });

  const sentA = await coordA.notifyIfBackground({ eventId: "evt-1", title: "Approval", body: "Need approval" });
  const sentB = await coordB.notifyIfBackground({ eventId: "evt-1", title: "Approval", body: "Need approval" });
  assert.equal(sentA, true);
  assert.equal(sentB, false);
  assert.equal(delivered.length, 1);

  coordA.dispose();
  coordB.dispose();
});

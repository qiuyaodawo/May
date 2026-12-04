import assert from "node:assert/strict";
import test from "node:test";
import {
  computeDiffCommentTarget,
  computeReadingStats,
  computeScrollFollowState,
  computeTranscriptWindow,
  createSignal,
  createStore,
  createWebUiI18n,
  dedupeBlocks,
  filterLocalCommandCompletions,
  formatMessage,
  groupBlocksByRun,
  isExceptionalBlock,
  isQuitSlashCommand,
  pairSplitRows,
  parsePatchRows,
  resolveRowLine,
  shallowEqualArray,
  shallowEqualRecord,
  summarizeDiffFiles,
  validateMcpHttpsUrl,
} from "../dist/index.js";
import { webUiAssets } from "../dist/assets.js";

test("createSignal and createStore notify selectively and unsubscribe cleanly via AbortSignal", () => {
  const controller = new AbortController();
  const sig = createSignal(1);
  const seen = [];
  sig.subscribe((value) => seen.push(value), { signal: controller.signal, immediate: true });
  sig.set(1);
  sig.set(2);
  sig.update((v) => v + 3);
  controller.abort();
  sig.set(99);
  assert.deepEqual(seen, [1, 2, 5]);

  const storeController = new AbortController();
  const store = createStore({ count: 0, tags: ["a", "b"], meta: { x: 1 } });
  const tagEvents = [];
  store.select(
    (s) => s.tags,
    (tags) => tagEvents.push(tags),
    {
      equals: shallowEqualArray,
      signal: storeController.signal,
      immediate: true,
    },
  );
  store.update((s) => ({ ...s, count: 1, tags: ["a", "b"] }));
  store.update((s) => ({ ...s, tags: ["a", "b", "c"] }));
  storeController.abort();
  store.update((s) => ({ ...s, tags: ["d"] }));
  assert.deepEqual(tagEvents, [
    ["a", "b"],
    ["a", "b", "c"],
  ]);
  assert.equal(shallowEqualRecord({ a: 1, b: 2 }, { a: 1, b: 2 }), true);
  assert.equal(shallowEqualRecord({ a: 1 }, { a: 2 }), false);
});

test("createWebUiI18n supports zh-CN default, en locale, brand interpolation, and webUiAssets respects locale/brand", async () => {
  const zh = createWebUiI18n({ brand: { name: "CustomAgent" } });
  assert.equal(zh.locale, "zh-CN");
  assert.equal(zh.t("command.quitLabel", { brand: zh.brandName }), "退出 CustomAgent");
  assert.equal(formatMessage("Hi {name} #{n}", { name: "May", n: 2 }), "Hi May #2");

  const en = createWebUiI18n({ locale: "en", brand: { name: "AcmeCode" } });
  assert.equal(en.locale, "en");
  assert.equal(en.t("sidebar.newSession"), "New session");
  assert.equal(
    en.t("command.quitConfirm", { brand: en.brandName }),
    "Shut down the current AcmeCode host and its Web server?",
  );

  const assets = await webUiAssets("AcmeCode", "session", { locale: "en", brand: { name: "AcmeCode" } });
  const html = assets.get("/")?.body ?? "";
  assert.match(html, /<html lang="en">/u);
  assert.match(html, /AcmeCode · Workbench/u);
  assert.ok(!html.includes("MaybeCode"));
  assert.ok(assets.has("/webui/index.js"));
  assert.ok(!assets.has("/webui/vendor-diff.js"));
});

test("reading-model computes dedupe, run grouping, scroll-follow state, and DOM windowing", () => {
  const blocks = [
    { id: "u1", kind: "user", text: "first", runId: "r1" },
    { id: "t1", kind: "tool", text: "ok", status: "running", runId: "r1" },
    { id: "t2", kind: "tool", text: "err", status: "failed", runId: "r1" },
    { id: "t1", kind: "tool", text: "ok2", status: "completed", runId: "r1" },
    { id: "u2", kind: "user", text: "second" },
    { id: "a2", kind: "assistant", text: "reply" },
  ];
  const deduped = dedupeBlocks(blocks);
  assert.equal(deduped.length, 5);
  assert.equal(isExceptionalBlock(deduped[2]), true);
  assert.equal(isExceptionalBlock(deduped[1]), false);

  const groups = groupBlocksByRun(deduped);
  assert.equal(groups.length, 2);
  assert.equal(groups[0]?.key, "r1");
  assert.equal(groups[1]?.key, "request:u2");
  assert.equal(groups[1]?.blocks.length, 2);

  const stats = computeReadingStats(deduped, [
    { id: "i1", blockId: "t2", title: "Approve", detail: "", toolName: "bash", choices: [] },
  ]);
  assert.deepEqual(stats, { toolCount: 2, runningTools: 0, pendingApprovals: 1, exceptionalTools: 1 });

  assert.deepEqual(
    computeScrollFollowState(
      { following: true, unread: true },
      { scrollTop: 950, scrollHeight: 1000, clientHeight: 100 },
    ),
    { following: true, unread: false },
  );
  assert.deepEqual(
    computeScrollFollowState(
      { following: true, unread: false },
      { scrollTop: 200, scrollHeight: 1000, clientHeight: 100 },
    ),
    { following: false, unread: false },
  );

  const windowed = computeTranscriptWindow(deduped, 2);
  assert.equal(windowed.hiddenCount, 3);
  assert.equal(windowed.rendered.length, 2);
  assert.equal(computeTranscriptWindow(deduped, 2, { disableWindowing: true }).hiddenCount, 0);
});

test("command-filter handles local completions, quit commands, and HTTPS MCP URL validation", () => {
  const local = filterLocalCommandCompletions("/de", "Display setting");
  assert.deepEqual(local, [{ value: "/details", label: "/details", description: "Display setting" }]);
  assert.deepEqual(filterLocalCommandCompletions("hello", "Display setting"), []);
  assert.equal(isQuitSlashCommand(" /quit "), true);
  assert.equal(isQuitSlashCommand("/exit"), true);
  assert.equal(isQuitSlashCommand("/help"), false);
  assert.equal(validateMcpHttpsUrl("https://example.com/auth")?.host, "example.com");
  assert.equal(validateMcpHttpsUrl("http://example.com/auth"), null);
  assert.equal(validateMcpHttpsUrl("https://user:pass@example.com/auth"), null);
  assert.equal(validateMcpHttpsUrl(""), null);
});

test("diff-model parses patches, pairs split rows, resolves lines, and computes shift-click comment ranges", () => {
  const patch = [
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1,3 +1,4 @@",
    " const a = 1;",
    "-const b = 2;",
    "+const b = 3;",
    "+const c = 4;",
    " export { a, b };",
  ].join("\n");

  const rows = parsePatchRows(patch);
  const split = pairSplitRows(rows);
  assert.ok(rows.some((row) => row.kind === "removed" && row.oldLine === "2"));
  assert.ok(rows.some((row) => row.kind === "added" && row.newLine === "3"));
  assert.ok(split.some((row) => row.left?.kind === "removed" && row.right?.kind === "added"));

  const addedRow = rows.find((row) => row.kind === "added" && row.newLine === "2");
  assert.ok(addedRow);
  assert.deepEqual(resolveRowLine(addedRow), { side: "new", line: 2 });

  const single = computeDiffCommentTarget({
    filePath: "src/app.ts",
    side: "new",
    lineNum: 2,
    lineText: "+const b = 3;",
    shiftKey: false,
    parsedRows: rows,
  });
  assert.equal(single.startLine, 2);
  assert.equal(single.endLine, 2);

  const range = computeDiffCommentTarget({
    filePath: "src/app.ts",
    side: "new",
    lineNum: 3,
    lineText: "+const c = 4;",
    shiftKey: true,
    previous: single,
    parsedRows: rows,
  });
  assert.equal(range.startLine, 2);
  assert.equal(range.endLine, 3);
  assert.match(range.excerpt, /const b = 3;/u);
  assert.match(range.excerpt, /const c = 4;/u);

  assert.deepEqual(
    summarizeDiffFiles([
      { additions: 3, deletions: 1 },
      { additions: 5, deletions: 2 },
    ]),
    { additions: 8, deletions: 3 },
  );
});

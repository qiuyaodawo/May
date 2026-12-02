import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { DEFAULT_LIGHT_THEME, Spinner, StatusBar, formatContextMeter, formatUsdCost } from "../dist/index.js";
import { TranscriptStore, TranscriptView, groupTranscriptItems } from "@sortedyuan/tui/transcript";
import { keyStroke } from "@sortedyuan/tui/keybindings";

function toolCompleted(id, name, input = { path: "a.ts" }) {
  return {
    type: "tool.completed",
    runId: "run-1",
    step: 1,
    timestamp: 1,
    seq: 1,
    call: { id, name, input },
    output: { ok: true },
  };
}

test("collapses consecutive exploration tool calls into an expandable summary group", () => {
  const store = new TranscriptStore();
  store.applyMayEvent({ ...toolCompleted("t1", "read"), seq: 1 });
  store.applyMayEvent({ ...toolCompleted("t2", "read"), seq: 2 });
  store.applyMayEvent({ ...toolCompleted("t3", "grep", { pattern: "foo" }), seq: 3 });
  store.applyMayEvent({ ...toolCompleted("t4", "glob", { pattern: "*.ts" }), seq: 4 });

  const view = new TranscriptView(store);
  const collapsed = stripVTControlCharacters(view.render({ width: 80, height: 10 }).lines.join("\n"));
  assert.match(collapsed, /Exploration \(4 calls: read×2, grep×1, glob×1\)/u);

  view.setFocused(true);
  view.handleKey(keyStroke("enter"));
  const expanded = stripVTControlCharacters(view.render({ width: 80, height: 20 }).lines.join("\n"));
  assert.doesNotMatch(expanded, /Exploration \(4 calls/u);
  assert.match(expanded, /read/u);
  assert.match(expanded, /grep/u);
  assert.match(expanded, /glob/u);
});

test("SAFETY: never folds pending approvals, failed tools, or interactive question calls", () => {
  const store = new TranscriptStore();
  store.applyMayEvent({ ...toolCompleted("r1", "read"), seq: 1 });
  store.applyMayEvent({ ...toolCompleted("r2", "read"), seq: 2 });
  // Failed read tool must NEVER be folded!
  store.applyMayEvent({
    type: "tool.failed",
    runId: "run-1",
    step: 1,
    timestamp: 2,
    seq: 3,
    call: { id: "r3", name: "read", input: { path: "missing.ts" } },
    error: { message: "File not found" },
  });
  // Interactive question call must NEVER be folded!
  store.applyMayEvent({ ...toolCompleted("q1", "question", { prompt: "Proceed?" }), seq: 4 });
  // Pending approval must NEVER be folded!
  store.applyPermissionEvent({
    type: "approval.requested",
    seq: 1,
    timestamp: 3,
    request: {
      id: "apr-1",
      createdAt: 3,
      tool: { name: "read", description: "Read file", inputSchema: {} },
      input: { path: "secret.env" },
      context: {
        runId: "run-1",
        step: 1,
        toolCallId: "r4",
        idempotencyKey: "k1",
        signal: new AbortController().signal,
        report() {},
      },
    },
  });
  // Running read tool with a pending approval must NOT fold either.
  store.applyMayEvent({
    type: "tool.started",
    runId: "run-1",
    step: 1,
    timestamp: 4,
    seq: 5,
    call: { id: "r4", name: "read", input: { path: "secret.env" } },
  });

  const grouped = groupTranscriptItems(store.items);
  assert.equal(grouped[0].kind, "exploration-group");
  assert.equal(grouped[0].items.length, 2);
  assert.equal(grouped[1].kind, "item");
  assert.equal(grouped[1].item.call.id, "r3");
  assert.equal(grouped[2].kind, "item");
  assert.equal(grouped[2].item.call.name, "question");
  assert.equal(grouped[3].kind, "item");
  assert.equal(grouped[3].item.kind, "approval");
  assert.equal(grouped[4].kind, "item");
  assert.equal(grouped[4].item.call.id, "r4");

  const rendered = stripVTControlCharacters(
    new TranscriptView(store).render({ width: 80, height: 25 }).lines.join("\n"),
  );
  assert.match(rendered, /Exploration \(2 calls: read×2\)/u);
  assert.match(rendered, /File not found/u);
  assert.match(rendered, /question/u);
  assert.match(rendered, /Approval required for read/u);
});

test("Spinner animates braille frames, respects reduced motion, and cleans up timers on dispose", (t) => {
  let ticks = 0;
  const spinner = new Spinner({
    label: "Working",
    isTTY: true,
    reducedMotion: false,
    intervalMs: 50,
    onTick: () => {
      ticks += 1;
    },
  });
  t.after(() => spinner.dispose());

  spinner.start();
  assert.equal(spinner.isRunning, true);
  assert.equal(spinner.frame, "⠋");
  spinner.tick();
  assert.equal(spinner.frame, "⠙");
  assert.equal(ticks, 1);
  assert.match(stripVTControlCharacters(spinner.render({ width: 30, height: 1 }).lines[0]), /⠙ Working/u);
  spinner.dispose();
  assert.equal(spinner.isRunning, false);

  const reduced = new Spinner({ isTTY: false, reducedMotion: true });
  t.after(() => reduced.dispose());
  reduced.start();
  assert.equal(reduced.frame, "●");
});

test("StatusBar renders branch, mode, context progress meter, cost, spinner, and light theme tokens exist", (t) => {
  const spinner = new Spinner({ isTTY: true, reducedMotion: false });
  t.after(() => spinner.dispose());
  spinner.start();

  assert.deepEqual(formatContextMeter({ usedTokens: 4200, maxTokens: 10000 }), {
    text: "[███░░░] 42%",
    percent: 42,
  });
  assert.equal(formatUsdCost(0.04), "$0.04");
  assert.equal(formatUsdCost(0.0025), "$0.0025");

  const bar = new StatusBar({
    branch: "main",
    mode: "YOLO",
    modeTone: "warning",
    status: "Running",
    spinner,
    running: true,
    contextUsage: { usedTokens: 4200, maxTokens: 10000 },
    estimatedCostUsd: 0.04,
    theme: DEFAULT_LIGHT_THEME,
  });
  const line = stripVTControlCharacters(bar.render({ width: 100, height: 1 }).lines[0]);
  assert.match(line, /main/u);
  assert.match(line, /YOLO/u);
  assert.match(line, /⠋ Running/u);
  assert.match(line, /\[███░░░\] 42%/u);
  assert.match(line, /\$0\.04/u);
  assert.equal(DEFAULT_LIGHT_THEME.name, "may-light");
  assert.ok(DEFAULT_LIGHT_THEME.syntax?.keyword);
});

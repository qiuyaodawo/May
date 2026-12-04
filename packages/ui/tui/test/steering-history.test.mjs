import assert from "node:assert/strict";
import { testOutputRoot } from "@sortedyuan/test-support";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import test from "node:test";
import { userMessage } from "@sortedyuan/may/core";
import { FileSessionStore } from "@sortedyuan/may/session/file-store";
import { TranscriptStore, TranscriptView } from "../dist/agent/transcript.js";

test("terminal transcript restores delivered steering from real file history in delivery order", async (t) => {
  const root = join(testOutputRoot, "tui", "steering");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "history-"));
  t.after(async () => {
    assert.ok(resolve(directory).startsWith(root + sep));
    await rm(directory, { recursive: true, force: true });
  });
  const store = new FileSessionStore(directory);
  let seq = 0;
  const record = (event) => store.append({ ...event, sessionId: "steering", seq: ++seq, timestamp: seq });
  await record({ type: "session.created" });
  const firstMessage = userMessage("Check the first requirement");
  const secondMessage = userMessage("Check the second requirement");
  await record({
    type: "input.steering.queued",
    input: { inputId: "first", message: firstMessage, runId: "active", status: "pending" },
  });
  await record({
    type: "input.steering.queued",
    input: { inputId: "second", message: secondMessage, runId: "active", status: "pending" },
  });
  const pending = new TranscriptStore();
  pending.loadHistory(await store.inspect("steering"));
  assert.equal(pending.items.length, 0);
  const messages = [firstMessage, secondMessage];
  await record({ type: "input.steering.delivered", runId: "active", step: 2, inputIds: ["first", "second"] });
  const deliveredAt = seq;
  await record({
    type: "input.steering.queued",
    input: { inputId: "cancelled", message: userMessage("Cancelled request"), status: "idle" },
  });
  await record({ type: "input.steering.finished", inputIds: ["cancelled"], status: "cancelled", reason: "Stopped" });
  const idleMessage = userMessage("Idle request");
  await record({
    type: "input.steering.queued",
    input: { inputId: "idle", message: idleMessage, status: "idle" },
  });
  await record({ type: "input.submitted", inputId: "idle", message: idleMessage });
  const history = await new FileSessionStore(directory).inspect("steering");
  const restored = new TranscriptStore();
  restored.loadHistory(history);
  assert.deepEqual(
    restored.items.map((item) => item.text),
    ["Check the first requirement", "Check the second requirement", "Idle request"],
  );
  assert.deepEqual(
    restored.items.slice(0, 2).map((item) => item.id),
    ["steering:active:2:0", "steering:active:2:1"],
  );
  const live = new TranscriptStore();
  const event = { type: "input.received", runId: "active", step: 2, seq: 1, timestamp: deliveredAt, messages };
  live.applyMayEvent(event);
  live.applyMayEvent(event);
  assert.deepEqual(live.items, restored.items.slice(0, 2));
  const rendered = new TranscriptView(restored).render({ width: 80, height: 20 }).lines.join("\n");
  assert.match(rendered, /Check the first requirement/);
  assert.match(rendered, /Check the second requirement/);
  assert.doesNotMatch(rendered, /Cancelled request/);
  restored.reset("another");
  assert.equal(restored.items.length, 0);
});

import assert from "node:assert/strict";
import { testOutputRoot } from "@sortedyuan/test-support";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import test from "node:test";
import { userMessage } from "@sortedyuan/may/core";
import { FileSessionStore } from "@sortedyuan/may/session/file-store";
import { UiProjection } from "../dist/projection.js";
import { recordedField, searchHistory } from "../dist/reading.js";

test("file history and live projection retain steering text, FIFO order, and full searchable fields", async (t) => {
  const root = join(testOutputRoot, "ui-client", "steering");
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
  await record({
    type: "input.submitted",
    message: { role: "user", content: [{ type: "text", text: "Original request" }] },
  });
  const first = "Additional context ".repeat(5000) + "search-at-end";
  const firstMessage = userMessage(first);
  const secondMessage = userMessage("Second message");
  await record({
    type: "input.steering.queued",
    input: { inputId: "first", message: firstMessage, runId: "active", status: "pending" },
  });
  await record({
    type: "input.steering.queued",
    input: { inputId: "second", message: secondMessage, runId: "active", status: "pending" },
  });
  const before = new UiProjection();
  before.history(await store.inspect("steering"));
  assert.equal(before.blocks.size, 1);
  const messages = [firstMessage, secondMessage];
  await record({ type: "input.steering.delivered", runId: "active", step: 1, inputIds: ["first", "second"] });
  await record({
    type: "input.steering.queued",
    input: { inputId: "cancelled", message: userMessage("Do not deliver"), status: "idle" },
  });
  await record({ type: "input.steering.finished", inputIds: ["cancelled"], status: "cancelled", reason: "Stopped" });
  const idleMessage = userMessage("Idle follow-up");
  await record({
    type: "input.steering.queued",
    input: { inputId: "idle", message: idleMessage, status: "idle" },
  });
  await record({ type: "input.submitted", inputId: "idle", message: idleMessage });

  const history = await new FileSessionStore(directory).inspect("steering");
  const projection = new UiProjection();
  projection.history(history);
  const blocks = [...projection.blocks.values()];
  assert.deepEqual(
    blocks.map((block) => block.id),
    ["input:2", "steering:active:1:0", "steering:active:1:1", `input:${seq}`],
  );
  assert.equal(blocks[1].runId, "active");
  assert.equal(blocks[2].text, "Second message");
  assert.equal(blocks[3].text, "Idle follow-up");
  assert.ok(blocks[1].text.length < first.length);
  assert.equal(recordedField(history, blocks[1], "text"), first);
  assert.deepEqual([...searchHistory(history, "search-at-end")], [blocks[1].id]);
  assert.equal(searchHistory(history, "Do not deliver").size, 0);

  const live = new UiProjection();
  const event = {
    type: "run.event",
    event: { type: "input.received", runId: "active", step: 1, seq: 1, timestamp: 1, messages },
  };
  live.event(event);
  live.event(event);
  assert.deepEqual([...live.blocks.values()], blocks.slice(1, 3));
});

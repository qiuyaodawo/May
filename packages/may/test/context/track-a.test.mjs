import assert from "node:assert/strict";
import test from "node:test";
import {
  createIncrementalInstructionTracker,
  InMemoryContextFactory,
  ShakeCompactionStrategy,
  shrinkMessagesForOverflow,
} from "@sortedyuan/may/context";
import { createContextCheckpointTools } from "@sortedyuan/may/context/checkpoint";
import { textContent, userMessage, validateMessages } from "@sortedyuan/may/core";
import { fc, pbtRuns } from "@sortedyuan/test-support";

const source = (id, text) => ({ id, text });

test("instructions keep the epoch prefix and emit ordered changes only", () => {
  const tracker = createIncrementalInstructionTracker([
    source("keep", "same"),
    source("remove", "gone"),
    source("b", "old"),
  ]);
  const base = tracker.instructions;
  assert.match(base, /gone/u);
  assert.equal(tracker.update([source("b", "old"), source("remove", "gone"), source("keep", "same")]), undefined);
  const delta = tracker.update([source("keep", "same"), source("b", "new"), source("a", "added")]);
  assert.equal(tracker.instructions, base);
  assert.equal(delta.role, "user");
  assert.deepEqual(JSON.parse(delta.content[0].text.split("\n")[1]), [
    { id: "a", operation: "add", text: "added" },
    { id: "b", operation: "replace", text: "new" },
    { id: "remove", operation: "remove" },
  ]);
  tracker.advanceEpoch();
  assert.doesNotMatch(tracker.instructions, /gone|old/u);
  assert.match(tracker.instructions, /new/u);
  assert.throws(() => tracker.update([source("a", ""), source("a", "duplicate")]), /Duplicate/u);
});

test("instruction deltas reconstruct the new source set and replay idempotently", () => {
  const sources = fc.dictionary(fc.constantFrom("one", "two", "three", "four"), fc.string({ minLength: 1 }));
  fc.assert(
    fc.property(sources, sources, (initial, next) => {
      const entries = (value) => Object.entries(value).map(([id, text]) => source(id, text));
      const tracker = createIncrementalInstructionTracker(entries(initial));
      const prefix = tracker.instructions;
      const reconstructed = new Map(Object.entries(initial));
      const delta = tracker.update(entries(next));
      for (const change of delta === undefined ? [] : JSON.parse(delta.content[0].text.split("\n")[1])) {
        if (change.operation === "remove") reconstructed.delete(change.id);
        else reconstructed.set(change.id, change.text);
      }
      assert.deepEqual(reconstructed, new Map(Object.entries(next)));
      assert.equal(tracker.instructions, prefix);
      assert.equal(tracker.update(entries(next).reverse()), undefined);
    }),
    { numRuns: pbtRuns(100) },
  );
});

test("committed compaction folds deltas into a new prefix and rollback preserves the old prefix", async () => {
  let current = "original";
  const { controller, context } = new InMemoryContextFactory().create({
    instructionEntriesSource: () => [source("host", current)],
    messages: [userMessage("older"), userMessage("latest")],
  });
  const initial = await context.snapshot();
  current = "changed";
  const updated = await context.snapshot();
  assert.equal(updated.instructions, initial.instructions);
  assert.match(updated.messages.at(-1).content[0].text, /changed/u);
  const dropOld = { name: "drop-old", compact: (snapshot) => snapshot.messages.slice(1) };
  const first = await controller.compact(dropOld);
  await controller.rollbackCompaction(first);
  assert.deepEqual(await context.snapshot(), updated);
  const next = await controller.compact(dropOld);
  controller.commitCompaction(next);
  assert.deepEqual((await context.snapshot()).messages, [userMessage("latest")]);
  assert.match((await context.snapshot()).instructions, /changed/u);
});

const calls = [
  { role: "assistant", content: [], toolCalls: [{ id: "read-1", name: "read", input: {} }] },
  { role: "tool", content: textContent("start " + "漢字".repeat(3_000) + " end"), toolCallId: "read-1", name: "read" },
];

test("emergency shrink preserves the latest user, tool pairing and the provider continuation", () => {
  const newest = userMessage("Keep this message");
  const pending = { role: "assistant", content: [], continuation: "server-tool-pause" };
  const sourceMessages = [userMessage("Old request"), ...calls, newest, pending];
  const compacted = shrinkMessagesForOverflow(sourceMessages, { targetRatio: 0.35 });
  validateMessages(compacted);
  assert.deepEqual(compacted.slice(-2), [newest, pending]);
  assert.ok(JSON.stringify(compacted).length < JSON.stringify(sourceMessages).length / 2);
});

test("shake offloads eligible tools and code while preserving recently cached messages", async () => {
  const artifacts = [];
  const code = "```ts\n" + "const x = 3;\n".repeat(160) + "```";
  const current = userMessage("Current");
  const first = userMessage("Cached");
  const compacted = await new ShakeCompactionStrategy({
    protectRecentTurns: 1,
    cacheProtectedPrefixCount: 1,
    storeArtifact(artifact) {
      artifacts.push(artifact);
      return `artifact:${artifact.id}`;
    },
  }).compact({ messages: [first, ...calls, { role: "assistant", content: textContent(code) }, current] });
  validateMessages(compacted);
  assert.deepEqual([compacted[0], compacted.at(-1)], [first, current]);
  assert.deepEqual(
    artifacts.map(({ kind }) => kind),
    ["tool-output", "code-block"],
  );
  assert.ok(artifacts.every(({ id }) => /^[a-f0-9]{64}$/u.test(id)));
  assert.match(compacted[2].content[0].text, /artifact:/u);
});

test("rewind removes investigation tool messages, retains subsequent user input and provides the report", async () => {
  const opening = userMessage("Investigate");
  const { context, controller } = new InMemoryContextFactory().create({ messages: [opening] });
  let snapshot = await context.snapshot();
  const [checkpoint, rewind] = createContextCheckpointTools({ snapshot: () => snapshot, controller: () => controller });
  await checkpoint.execute({ name: "start", goal: "find cause" }, { runId: "investigation" });
  const update = userMessage("Check Windows too");
  await context.append([...calls, update]);
  snapshot = await context.snapshot();
  assert.deepEqual(await rewind.execute({ name: "start", report: "Found the cause." }, { runId: "investigation" }), {
    checkpoint: "start",
    scheduled: true,
  });
  const result = await context.snapshot();
  assert.deepEqual(result.messages.slice(0, 2), [opening, update]);
  assert.match(result.messages.at(-1).content[0].text, /Goal: find cause\nFound the cause/u);
  assert.equal(snapshot.messages[2].role, "tool");
});

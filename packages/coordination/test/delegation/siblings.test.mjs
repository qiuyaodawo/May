import assert from "node:assert/strict";
import test from "node:test";
import { canMessageSibling, resolveSubagentConfiguration, siblingInstructions } from "../../dist/delegation/index.js";

test("peer routing requires distinct tasks with a shared parent and two enabled roles", () => {
  const configuration = resolveSubagentConfiguration({
    roles: { worker: { messaging: true }, reviewer: { messaging: true }, isolated: {} },
  });
  const a = { id: "a", agent: "worker", parentTaskId: "request", status: "running" };
  const b = { ...a, id: "b", agent: "reviewer", input: "private brief", status: "queued" };
  const excluded = [a, { ...b, parentTaskId: "a" }, { ...b, agent: "isolated" }, { ...b, agent: "unknown" }];
  for (const peer of excluded) {
    assert.equal(canMessageSibling(configuration, a, peer), false);
    assert.equal(canMessageSibling(configuration, peer, a), false);
  }
  assert.equal(
    canMessageSibling(configuration, { ...a, parentTaskId: undefined }, { ...b, parentTaskId: undefined }),
    false,
  );
  assert.equal(canMessageSibling(configuration, a, b), true);
  const instructions = siblingInstructions(configuration, a, [
    ...excluded,
    b,
    { ...b, id: "gone", status: "completed" },
  ]);
  assert.match(instructions, /b \(reviewer\)/u);
  assert.doesNotMatch(instructions, /private brief|gone|isolated|unknown/u);
});

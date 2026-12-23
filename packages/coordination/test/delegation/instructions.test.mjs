import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultSubagentConfiguration,
  delegationInstructions,
  resolveSubagentConfiguration,
  subagentInstructions,
} from "../../dist/delegation/index.js";

test("the active parent chooses how to delegate within the configured request limits", () => {
  const configuration = resolveSubagentConfiguration({
    maxModelCalls: 19,
    maxTotalTokens: 55_000,
    limits: { maxConcurrent: 3 },
  });
  assert.equal(delegationInstructions(configuration, false), "");
  const instructions = delegationInstructions(configuration, true);
  assert.match(instructions, /Work alone on small edits/u);
  assert.match(instructions, /Batch independent investigations/u);
  assert.match(instructions, /review the prerequisite first/u);
  assert.match(instructions, /concurrency limit is 3/u);
  assert.match(instructions, /19 model calls and 55000 tokens/u);
  assert.match(instructions, /Reserve budget for verification/u);
  for (const limits of [{ maxTasks: 1 }, { maxDepth: 1 }]) {
    const solo = delegationInstructions(resolveSubagentConfiguration({ limits }), true);
    assert.match(solo, /request limits exclude child tasks/u);
    assert.doesNotMatch(solo, /Batch independent investigations/u);
  }
});

test("baseline keeps the existing parent and child prompts without strategy guidance", () => {
  const configuration = resolveSubagentConfiguration({
    guidance: "baseline",
    roles: { worker: { delegateTo: ["worker"], messaging: false } },
  });
  const parent = delegationInstructions(configuration, true);
  assert.match(parent, /Assign file ownership explicitly/u);
  assert.doesNotMatch(parent, /Choosing how to collaborate|wait_for_messages/u);
  const child = { base: "Task", workspace: ".", role: configuration.roles[0], maxDepthReached: false };
  const baseline = subagentInstructions({ ...child, configuration });
  assert.equal(baseline, subagentInstructions(child));
  assert.match(baseline, /Authorized roles: worker/u);
  assert.doesNotMatch(baseline, /Choosing how to collaborate/u);
});

test("uncapped requests describe the same limits to parents and delegating children", () => {
  const configuration = resolveSubagentConfiguration({
    maxModelCalls: null,
    maxTotalTokens: 60000,
    scheduling: { strategy: "competing", waitPolicy: "first-success" },
  });
  const role = configuration.roles[0];
  const parent = delegationInstructions(configuration, true);
  const child = subagentInstructions({ base: "", workspace: ".", configuration, role, maxDepthReached: false });
  for (const prompt of [parent, child]) {
    assert.equal(prompt.match(/uncapped model calls and 60000 tokens/gu)?.length, 1);
    assert.doesNotMatch(prompt, /null model|undefined model/u);
    assert.match(prompt, /Messaging between children/u);
  }
  assert.match(parent, /Compare distinct hypotheses/u);
  assert.match(parent, /Default wait policy: first-success/u);
});

test("messaging guidance follows authorized child roles independently of the strategy selection", () => {
  const roles = {
    worker: { delegateTo: ["reviewer", "reader"], messaging: true },
    reviewer: { messaging: true },
    reader: { messaging: false },
  };
  const configuration = resolveSubagentConfiguration({ roles, guidance: "baseline" });
  const parent = delegationInstructions(configuration, true);
  assert.match(parent, /eligible roles \(worker, reviewer\)/u);
  assert.match(parent, /wait_for_messages/u);
  assert.doesNotMatch(parent, /Choosing how to collaborate/u);
  for (const limits of [{ maxTasks: 2 }, { maxTaskTurns: 1 }]) {
    const restricted = resolveSubagentConfiguration({ roles, limits });
    assert.doesNotMatch(delegationInstructions(restricted, true), /wait_for_messages/u);
  }
  const child = { base: "Task", workspace: ".", role: configuration.roles[0], configuration, maxDepthReached: false };
  assert.match(subagentInstructions(child), /eligible roles \(reviewer\)/u);
  assert.doesNotMatch(subagentInstructions({ ...child, maxDepthReached: true }), /Messaging between children/u);
  const solo = delegationInstructions(resolveSubagentConfiguration({ roles: { worker: { messaging: false } } }), true);
  assert.match(solo, /Choosing how to collaborate/u);
  assert.doesNotMatch(solo, /wait_for_messages/u);
});

test("only children who can delegate receive the collaboration strategy", () => {
  const configuration = defaultSubagentConfiguration();
  const role = configuration.roles[0];
  const child = { base: "Task", workspace: ".", role, configuration, maxDepthReached: false };
  const prompt = subagentInstructions(child);
  assert.match(prompt, /Choosing how to collaborate/u);
  assert.doesNotMatch(prompt, /undefined tokens/u);
  for (const change of [{ maxDepthReached: true }, { role: { ...role, delegateTo: [] } }]) {
    assert.doesNotMatch(subagentInstructions({ ...child, ...change }), /Choosing how to collaborate/u);
  }
});

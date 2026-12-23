import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { options, plan, settings, fixtureName, suite, work } from "./profiles.mjs";
import { localTasks, verifyArtifacts, verifierMetrics } from "./tasks.mjs";
import { acceptance, metrics, summarize, totalCost } from "./experiment.mjs";
import { connect } from "./relay.mjs";
import { scripted } from "./transport-fixture.mjs";
import { compare } from "./compare.mjs";
import { limitsObserved, reconcile, taskEvidence } from "./evidence.mjs";

test("only explicit names select extra local task directories", (t) => {
  mkdirSync(work, { recursive: true });
  const directory = mkdtempSync(join(work, "selection-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, "extra-1"));
  mkdirSync(join(directory, "bad.name"));
  mkdirSync(join(directory, "--other"));
  writeFileSync(join(directory, "regular-file"), "");
  const names = localTasks(directory, suite);
  assert.deepEqual(names, [suite, "extra-1"]);
  assert.deepEqual(options([], names, true).tasks, [suite]);
  assert.deepEqual(options(["--tasks", "extra-1"], names, true).tasks, ["extra-1"]);
  for (const task of ["../extra-1", "extra-1/../../", "missing", "regular-file", "bad.name"])
    assert.throws(() => options(["--tasks", task], names, true));
});

test("each declared artifact must be a successful file from the main service", () => {
  const files = ["/app/a.txt", "/app/data/b.csv"];
  const manifest = files.map((source) => ({ source, type: "file", status: "ok", service: null }));
  assert.equal(verifyArtifacts(files, manifest), true);
  assert.equal(verifyArtifacts([], manifest), false);
  assert.equal(verifyArtifacts(files, manifest.slice(1)), false);
  for (const patch of [{ type: "directory" }, { service: "secondary" }, { status: "failed" }])
    assert.equal(verifyArtifacts(files, [{ ...manifest[0], ...patch }, manifest[1]]), false);
});

test("offline mode cannot select unknown tasks or expand the matrix implicitly", () => {
  const tasks = ["totals", "order"];
  assert.equal(options([], tasks, true).profile, fixtureName);
  assert.deepEqual(options([], tasks, true).tasks, ["totals"]);
  for (const args of [
    ["--tasks", "../tasks"],
    ["--repeat", "-3"],
    ["--repeat", "0"],
    ["--variants", "X"],
    ["--variants", "D,D"],
  ]) {
    assert.throws(() => options(args, tasks, true));
  }
});

test("A and E keep baseline settings and resource comparisons hold the step cap constant", () => {
  assert.deepEqual(settings("A"), { git: false, subagents: false });
  assert.deepEqual(settings("E"), { git: false });
  assert.deepEqual(settings("C"), { ...settings("B"), budgetAwareness: true });
  assert.deepEqual(settings("D"), { ...settings("C"), delivery: true });
  assert.equal(settings("D").maxSteps, 64);
  assert.equal(settings("G").maxSteps, 32);
  assert.equal(settings("F").maxSteps, settings("G").maxSteps);
  assert.equal(settings("G").subagents.reserveMainCalls, 8);
});

test("variants G through L isolate call, time, soft budget, scheduling and single-agent settings", () => {
  const source = {
    defaults: {
      guidance: "adaptive",
      workerMessaging: true,
      maxModelCalls: 128,
      limits: { maxDurationMs: 900000, maxConcurrent: 2 },
    },
  };
  const task = { officialAgentTimeoutSeconds: 28800 };
  const trial = (id) => plan(id, {}, source, task);
  const g = trial("G");
  assert.equal(g.requestLimit, 100);
  assert.equal(g.agentTimeoutSeconds, 1800);
  assert.equal(g.limits.request.limits.maxDurationMs.source, "build");
  assert.equal(trial("H").requestLimit, 180);
  assert.deepEqual(settings("H"), { ...g.settings, subagents: { ...g.settings.subagents, maxModelCalls: 180 } });
  const i = trial("I");
  assert.equal(i.limits.request.limits.maxDurationMs.value, 1800000);
  assert.equal(i.limits.request.limits.maxDurationMs.source, "variant");
  assert.equal(i.limits.request.limits.maxConcurrent.value, 2);
  assert.equal(i.limits.request.childRun.value.maxDurationMs, 750000);
  assert.equal(i.limits.request.reserveMainCalls.value, 12);
  assert.equal(i.limits.request.childRun.value.maxSteps, 64);
  assert.equal(i.settings.maxSteps, 80);
  const j = settings("J");
  assert.equal(j.subagents.defaultBudget.softModelCalls, 24);
  assert.deepEqual(j.subagents, { ...i.settings.subagents, defaultBudget: j.subagents.defaultBudget });
  assert.equal(j.subagents.scheduling, undefined);
  assert.equal(settings("K").subagents.scheduling.waitPolicy, "batch");
  assert.equal(settings("K").subagents.limits.maxConcurrent, 3);
  assert.equal(settings("K").subagents.limits.maxDepth, 2);
  assert.deepEqual(trial("K").limits.request.guidance, { source: "build", value: "adaptive" });
  assert.deepEqual(trial("K").limits.request.workerMessaging, { source: "build", value: true });
  assert.equal(plan("K", {}, {}, task).limits.request.workerMessaging.source, "unknown");
  assert.equal(trial("L").limits.request, null);
  assert.equal(trial("L").settings.maxSteps, 180);
  assert.equal(trial("E").limits.request.maxModelCalls.value, 128);
  assert.equal(plan("E", {}, {}, task).limits.request.maxModelCalls.source, "unknown");
});

test("CLI relay, May and Harbor ceilings are independent and cannot exceed the official timeout", () => {
  const choose = (...args) => options(["--profile", "local", "--variants", "K", ...args], [suite]);
  const trial = (opts, officialAgentTimeoutSeconds = 28800) => plan("K", opts, {}, { officialAgentTimeoutSeconds });
  const overrides = choose("--request-limit", "off", "--shared-calls", "off", "--agent-timeout-seconds", "official");
  const unlimited = trial(overrides);
  assert.equal(unlimited.requestLimit, null);
  assert.equal(unlimited.settings.subagents.maxModelCalls, null);
  assert.equal(unlimited.settings.subagents.reserveMainCalls, undefined);
  assert.equal(unlimited.limits.request.maxModelCalls.source, "--shared-calls");
  assert.equal(unlimited.agentTimeoutSeconds, 28800);
  assert.equal(unlimited.limits.agentSeconds.source, "task.toml");
  const local = choose("--request-limit", "145", "--shared-calls", "135", "--agent-timeout-seconds", "800");
  assert.equal(trial(local).requestLimit, 145);
  assert.equal(trial(local).settings.subagents.maxModelCalls, 135);
  assert.equal(trial(local).agentTimeoutSeconds, 800);
  assert.equal(trial(local, 60).agentTimeoutSeconds, 60);
  assert.equal(trial(choose("--request-limit", "off")).settings.subagents.maxModelCalls, 180);
  assert.equal(trial(choose("--shared-calls", "off")).requestLimit, 180);
  assert.equal(plan("G", {}, {}).agentTimeoutSeconds, 300);
  for (const value of ["0", "NaN", "2.5", "1e5", "9007199254740992"])
    assert.throws(() => choose("--request-limit", value));
  assert.throws(() => choose("--agent-timeout-seconds", "off"));
  assert.throws(() => choose("--shared-calls", "12"));
  assert.equal(choose("--shared-calls", "10001").sharedCalls, 10001);
  assert.throws(() => options(["--agent-timeout-seconds", "300"], [suite], true));
  assert.throws(() => options(["--variants", "L", "--shared-calls", "100"], [suite], true));
});

test("handoff requires explicit live selection and enabled delegation", () => {
  const tasks = ["totals", "order", "handoff"];
  const args = ["--profile", "test", "--tasks", "handoff"];
  assert.deepEqual(options([], tasks, true).tasks, ["totals"]);
  assert.throws(() => options([...args, "--variants", "G"], tasks, true), /requires --live/u);
  assert.throws(() => options([...args, "--live", "--variants", "E,D"], tasks, true), /requires --live/u);
  assert.deepEqual(options([...args, "--live", "--variants", "E,F,G"], tasks, true).tasks, ["handoff"]);
});

test("a correct handoff answer requires independent Session, dispatch, and main Agent evidence", () => {
  const answer = { task: "handoff", delivered: true, reward: 1, stopReason: "end_turn" };
  const handoff = { mainCreated: true, delegateCalls: 1, readOnlyWorkers: 1, mainWrote: true, mainChecked: true };
  const check = (changes, sessions = 2) =>
    acceptance({ ...answer, usage: { events: { "session.created": sessions }, handoff: { ...handoff, ...changes } } });
  assert.deepEqual(acceptance({ ...answer, task: "totals" }), { success: true });
  assert.deepEqual(acceptance(answer), { delegated: false, success: false });
  assert.deepEqual(check({}, 1), { delegated: false, success: false });
  for (const key of ["mainCreated", "delegateCalls", "readOnlyWorkers"]) {
    assert.deepEqual(check({ [key]: 0 }), { delegated: false, success: false });
  }
  for (const key of ["mainWrote", "mainChecked"]) {
    assert.deepEqual(check({ [key]: false }), { delegated: true, success: false });
  }
  assert.deepEqual(check({}), { delegated: true, success: true });
});

test("partial records count toward denominators, incomplete metrics stay absent", () => {
  const summary = summarize([
    { variant: "D", task: "a", success: true, delivered: true, reward: 1, costUsd: 0.3, tokens: 17 },
    { variant: "D", task: "a", limited: true, delivered: true, reward: 1, costUsd: null },
    { variant: "D", task: "b", error: "timeout" },
    { variant: "D", task: "b", status: "pending" },
  ]).D;
  assert.equal(summary.successRate, 0.25);
  assert.equal(summary.deliveryRate, 0.5);
  assert.equal(summary.errorRate, 0.25);
  assert.equal(summary.rewardRate, 0.5);
  assert.deepEqual(summary.costUsd, { mean: 0.3, count: 1 });
  assert.deepEqual(summary.byTask.b, { planned: 2, passed: 0 });
  assert.equal(metrics({ summary: { prompt_response: { stopReason: "max_turn_requests" } } }).limited, true);
  assert.equal(metrics({ usage: { events: { "run.budget.exceeded": 1 }, complete: false } }).tokens, null);
});

test("pricing is per request, and never uses zero as a missing price", () => {
  const usage = {
    complete: true,
    calls: [
      { inputTokens: 100, outputTokens: 40 },
      { inputTokens: 90, outputTokens: 20 },
    ],
  };
  const prices = {
    inputUsdPerMillion: 1,
    outputUsdPerMillion: 2,
    tiers: [{ minInputTokens: 100, inputUsdPerMillion: 2, outputUsdPerMillion: 3 }],
  };
  assert.equal(totalCost(usage), null);
  assert.equal(totalCost({ ...usage, complete: false }, prices), null);
  assert.ok(Math.abs(totalCost(usage, prices) - 0.00045) < 1e-12);
});

test("relay rejects other models, routes and tokens, and enforces request count", async (t) => {
  const relay = await connect({
    profile: fixtureName,
    model: { model: fixtureName },
    settings: settings("B"),
    limit: 1,
    fixture: scripted([]),
  });
  t.after(relay.close);
  const client = relay.connection.providers.local;
  const url = client.baseURL.replace("host.docker.internal", "127.0.0.1");
  const headers = { authorization: "Bearer " + client.apiKey };
  const post = (model) =>
    fetch(url + "/responses", {
      method: "POST",
      headers,
      body: JSON.stringify({ model, instructions: "run instructions" }),
    });
  assert.equal((await fetch(url + "/models")).status, 403);
  assert.equal((await fetch(url + "/invalid", { headers })).status, 403);
  assert.equal((await post(fixtureName)).status, 200);
  assert.equal((await post(fixtureName)).status, 429);
  assert.equal(relay.calls.forwarded, 1);
  assert.equal(relay.calls.blocked, 1);
  assert.equal(relay.systemPrompts.length, 1);
  assert.equal(relay.systemPrompts[0].requests, 1);
  assert.match(relay.systemPrompts[0].sha256, /^[a-f0-9]{64}$/u);
  assert.doesNotMatch(JSON.stringify(relay.systemPrompts), /run instructions/u);
  const another = await connect({
    profile: fixtureName,
    model: { model: fixtureName },
    settings: settings("B"),
    limit: null,
    fixture: scripted([]),
  });
  t.after(another.close);
  const local = another.connection.providers.local;
  const response = await fetch(local.baseURL.replace("host.docker.internal", "127.0.0.1") + "/responses", {
    method: "POST",
    headers: { authorization: "Bearer " + local.apiKey },
    body: JSON.stringify({ model: "unselected" }),
  });
  assert.equal(response.status, 403);
  assert.equal(another.calls.forwarded, 0);
  for (let index = 0; index < 2; index++) {
    const result = await fetch(local.baseURL.replace("host.docker.internal", "127.0.0.1") + "/responses", {
      method: "POST",
      headers: { authorization: "Bearer " + local.apiKey },
      body: JSON.stringify({ model: fixtureName }),
    });
    assert.equal(result.status, 200);
  }
  assert.equal(another.calls.blocked, 0);
  assert.equal(another.calls.forwarded, 2);
  await assert.rejects(connect({}), /positive request limit/u);
});

test("voluntary partial results remain distinct from delivery reserves and hard stops", () => {
  const usage = {
    events: {},
    runs: [
      {
        taskId: "request",
        status: "yielded",
        partial: [{ tool: "delegate_tasks", timestamp: 100, tasks: ["a", "b", "c"] }],
      },
      { taskId: "a", status: "yielded", startedAt: 101, calls: 2, attempts: 2 },
      { taskId: "a", status: "completed", startedAt: 110, calls: 1, attempts: 1, submission: "partial" },
      { taskId: "b", status: "limited", startedAt: 200, calls: 0, attempts: 1, reason: "DELIVERY_RESERVE_CALLS" },
      { taskId: "request", status: "completed" },
    ],
    coordination: {
      ledger: { calls: 4, settled: 4, byTask: { request: 1, a: 3 } },
      tasks: [
        { id: "b", status: "failed" },
        { id: "c", status: "cancelled" },
      ],
    },
  };
  const result = metrics({ usage, summary: { prompt_response: { stopReason: "end_turn" } } });
  assert.equal(result.limited, true);
  assert.equal(result.hardLimited, false);
  assert.equal(result.childLimited, true);
  assert.equal(result.partial, true);
  assert.equal(result.childTasks, 3);
  assert.equal(result.childrenWithRun, 2);
  assert.equal(result.limitedChildren, 1);
  const partialOnly = {
    runs: usage.runs.filter((run) => run.taskId === "a"),
    coordination: { tasks: [{ id: "a", partial: true }] },
    events: {},
  };
  assert.deepEqual(limitsObserved({ usage: partialOnly }), {
    limited: false,
    childLimited: false,
    hardLimited: false,
    partial: true,
  });
  assert.equal(taskEvidence(partialOnly).children[0].outcome, "partial");
  assert.equal(result.zeroCompletedChildren, 1);
  assert.equal(result.zeroReservationChildren, 2);
  assert.equal(result.maxDispatchToRunMs, 100);
  assert.equal(result.children.find((row) => row.id === "a").completedCalls, 3);
  assert.equal(result.children.find((row) => row.id === "b").outcome, "limited");
  assert.equal(result.children.find((row) => row.id === "c").dispatchToRunMs, null);
  assert.equal(limitsObserved({ usage, requests: { blocked: 1 } }).hardLimited, true);
  assert.equal(limitsObserved({ error: "AgentTimeoutError" }).hardLimited, true);
  assert.equal(
    limitsObserved({ usage: { ...usage, runs: [{ taskId: "request", reason: "MAX_STEPS_EXCEEDED" }] } }).hardLimited,
    true,
  );
  assert.equal(taskEvidence(undefined), null);
});

test("relay reconciliation retains unpriced, missing and unmatched evidence", () => {
  const requests = { requested: 4, forwarded: 3, blocked: 1 };
  const usage = { events: { "model.attempt.started": 3, "model.attempt.completed": 3 } };
  assert.equal(reconcile({ requests }).matched, null);
  assert.equal(reconcile({ requests, usage }).matched, true);
  usage.coordination = { ledger: { calls: 4, settled: 3 } };
  const result = reconcile({ requests, usage });
  assert.equal(result.matched, false);
  assert.equal(result.forwardedMinusReserved, -1);
  assert.equal(result.forwardedMinusCompleted, 0);
});

test("historical comparisons reclassify G from evidence and reject incomparable candidates", () => {
  const trial = {
    variant: "G",
    task: suite,
    taskChecksum: "same",
    status: "finished",
    calls: 100,
    limited: false,
    usage: { events: {}, runs: [{ taskId: "child", status: "limited", calls: 1, attempts: 1 }] },
  };
  const report = { mode: "terminal-bench", requestLimit: 100, records: [trial] };
  const candidate = { ...report, records: [{ ...trial, variant: "K", calls: 150, usage: { events: {}, runs: [] } }] };
  const output = compare(report, candidate);
  assert.equal(output.baseline.limitedRate, 1);
  assert.equal(output.baseline.hardLimitedRate, 0);
  assert.equal(output.changeFromG.K.childLimitedRate, -1);
  assert.equal(output.changeFromG.K.calls, 50);
  assert.equal(output.changeFromG.K.costUsd, null);
  assert.throws(() => compare(report, { ...candidate, model: "different" }), /model/u);
  candidate.records[0].taskChecksum = "other";
  assert.throws(() => compare(report, candidate), /checksum/u);
});

test("hard Run limits and admission stops before a child Run remain distinguishable", () => {
  for (const reason of ["SHARED_BUDGET_EXHAUSTED", "MAX_STEPS_EXCEEDED", "RUN_BUDGET_EXCEEDED"]) {
    const usage = { events: {}, runs: [{ taskId: "child", reason, status: "failed", calls: 0, attempts: 0 }] };
    const result = metrics({ usage });
    assert.equal(result.limited, true);
    assert.equal(result.childLimited, true);
    assert.equal(result.hardLimited, true);
    assert.equal(result.children[0].outcome, "limited");
  }
  const result = metrics({
    usage: {
      events: {},
      runs: [],
      coordination: { tasks: [{ id: "child", status: "failed", limitedBy: "DELEGATION_NO_TIME" }] },
    },
  });
  assert.equal(result.limited, true);
  assert.equal(result.childLimited, true);
  assert.equal(result.hardLimited, false);
  assert.equal(result.children[0].completedCalls, null);
  assert.equal(result.children[0].reason, "DELEGATION_NO_TIME");
});

test("verifier metrics keep aggregate exact-match evidence without test cases", () => {
  const criteria = [
    { name: "test_train_exact_match", value: 1 },
    { name: "test_hidden_exact_match", value: 0, reasoning: "2/5 hidden test pairs failed.\nprivate" },
  ];
  const details = { reward: { components: [{ detail: { criteria } }] } };
  assert.deepEqual(verifierMetrics(suite, details), {
    checksPassed: 1,
    checksTotal: 2,
    trainMatchRate: 1,
    hiddenMatchRate: 0.6,
    hiddenMatches: { matched: 3, total: 5 },
  });
  for (const reason of ["private", "1/0 hidden test pairs failed.", "2/5 train pairs failed."]) {
    criteria[1].reasoning = reason;
    assert.equal(verifierMetrics(suite, details).hiddenMatchRate, undefined);
  }
  assert.deepEqual(verifierMetrics(suite, null), {});
  assert.deepEqual(verifierMetrics("other", details), { checksPassed: 1, checksTotal: 2 });
});

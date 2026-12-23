import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runtime, plan, work } from "./profiles.mjs";
import { connect, provider } from "./relay.mjs";
import { taskEvidence, limitsObserved, reconcile } from "./evidence.mjs";
import { priceUsage, validateTokenPrices } from "../../packages/may/dist/core/index.js";

export function save(path, data) {
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
}

export function summarize(records) {
  const result = {};
  for (const variant of new Set(records.map((r) => r.variant))) {
    const rows = records.filter((r) => r.variant === variant);
    const proportion = (predicate) => rows.filter(predicate).length / rows.length;
    const mean = (key) => {
      const present = rows.map((row) => row[key]).filter(Number.isFinite);
      return {
        count: present.length,
        mean: present.length ? present.reduce((a, b) => a + b, 0) / present.length : null,
      };
    };
    result[variant] = {
      planned: rows.length,
      rewardRate: proportion((r) => r.reward === 1),
      checksPassed: mean("checksPassed"),
      checksTotal: mean("checksTotal"),
      trainMatchRate: mean("trainMatchRate"),
      hiddenMatchRate: mean("hiddenMatchRate"),
      successRate: proportion((r) => r.success === true),
      deliveryRate: proportion((r) => r.delivered === true),
      errorRate: proportion((r) => r.error !== undefined),
      limitedRate: proportion((r) => r.limited === true),
      hardLimitedRate: proportion((r) => r.hardLimited === true),
      childLimitedRate: proportion((r) => r.childLimited === true),
      partialRate: proportion((r) => r.partial === true),
      childTasks: mean("childTasks"),
      deferred: mean("deferred"),
      rejected: mean("rejected"),
      partialSubmissions: mean("partialSubmissions"),
      completeSubmissions: mean("completeSubmissions"),
      limitedChildren: mean("limitedChildren"),
      zeroCompletedChildren: mean("zeroCompletedChildren"),
      zeroReservationChildren: mean("zeroReservationChildren"),
      submittedChildren: mean("submittedChildren"),
      partialChildren: mean("partialChildren"),
      maxDispatchToRunMs: mean("maxDispatchToRunMs"),
      repeatedChildInputs: mean("repeatedChildInputs"),
      concurrentToolMs: mean("concurrentToolMs"),
      durationMs: mean("durationMs"),
      costUsd: mean("costUsd"),
      tokens: mean("tokens"),
      calls: mean("calls"),
      toolCalls: mean("toolCalls"),
      toolErrors: mean("toolErrors"),
      byTask: Object.fromEntries(
        [...new Set(rows.map((r) => r.task))].map((task) => {
          const cases = rows.filter((r) => r.task === task);
          return [task, { planned: cases.length, passed: cases.filter((r) => r.success === true).length }];
        }),
      ),
    };
  }
  return result;
}

export function totalCost(usage, prices) {
  if (!usage?.complete || !usage.calls?.length) return null;
  const amounts = usage.calls.map((u) => priceUsage(u, prices));
  if (!amounts.every((p) => p.currency === "USD" && p.complete)) return null;
  return amounts.reduce((sum, p) => sum + p.amount, 0);
}

export function metrics({ summary, usage }) {
  const stopReason = summary?.prompt_response?.stopReason ?? null;
  return {
    stopReason,
    ...limitsObserved({ stopReason, usage }),
    ...taskEvidence(usage),
    ...usage?.toolOverlap,
    usage,
    tokens: usage?.complete ? usage.usage.totalTokens : null,
    toolCalls: usage?.events["tool.started"] ?? null,
    toolErrors: usage?.events["tool.failed"] ?? (usage ? 0 : null),
  };
}

export function acceptance(record) {
  const { task, usage, error, reward, delivered, stopReason } = record;
  const evidence = usage?.handoff;
  const delegated =
    usage?.events["session.created"] >= 2 &&
    evidence?.mainCreated === true &&
    evidence.delegateCalls > 0 &&
    evidence.readOnlyWorkers > 0;
  const accepted = !error && reward === 1 && delivered === true && stopReason === "end_turn";
  return task === "handoff"
    ? { delegated, success: accepted && delegated && evidence.mainWrote === true && evidence.mainChecked === true }
    : { success: accepted };
}

export async function experiment({ options, mode, trial, setup, fixture, tasks }) {
  if (options.prices !== undefined) validateTokenPrices(options.prices);
  const current = runtime();
  const baseline = options.variants.some((v) => ["A", "E"].includes(v)) ? runtime(true) : undefined;
  const model = options.live ? provider(options.profile) : { model: options.profile };
  const id = randomUUID(),
    directory = join(work, "runs", id);
  const base = join(work, "..", current.source.base);
  mkdirSync(directory, { recursive: true });
  const records = [];
  for (let n = 1; n <= options.repeat; n++) {
    for (const task of options.tasks) {
      for (const variant of options.variants) {
        const build = ["A", "E"].includes(variant) ? baseline : current;
        records.push({
          variant,
          task,
          repetition: n,
          source: build.source,
          ...plan(variant, options, build.source, tasks?.[task]),
          status: "pending",
        });
      }
    }
  }
  const report = {
    mode,
    model: model.model,
    reasoningEffort: model.effort ?? null,
    profile: options.profile,
    harbor: "0.30.0",
    acp: "0.12.1",
    ...(records.every((record) => record.requestLimit === records[0].requestLimit)
      ? { requestLimit: records[0].requestLimit }
      : {}),
    prices: options.prices,
    records,
  };
  const update = () => save(join(directory, "report.json"), { ...report, variants: summarize(records) });
  console.log("Experiment", directory);
  update();
  await setup?.({ current, baseline, base, directory, records });
  for (const record of records) {
    const { variant, task, repetition } = record;
    const name = variant + "-" + task + "-" + repetition;
    const dir = join(directory, name);
    mkdirSync(dir);
    const build = ["A", "E"].includes(variant) ? baseline : current;
    const relay = await connect({
      profile: options.profile,
      model,
      settings: record.settings,
      limit: record.requestLimit,
      fixture: fixture?.(task),
    });
    const start = Date.now();
    console.log("Starting", name);
    try {
      record.status = "running";
      update();
      Object.assign(record, await trial({ connection: relay.connection, build, current, base, record, id, name, dir }));
      record.status = "finished";
    } catch (error) {
      record.status = "error";
      record.error = error.message;
      console.error("Execution error", record.error);
    } finally {
      relay.close();
      record.durationMs = Date.now() - start;
      record.requests = relay.calls;
      record.systemPrompts = relay.systemPrompts;
      record.calls = relay.calls.forwarded;
      Object.assign(record, limitsObserved(record));
      record.reconciliation = reconcile(record);
      if (record.usage && !record.reconciliation.matched) {
        record.usage.complete = false;
        record.tokens = null;
      }
      if (record.costUsd == null) record.costUsd = options.live ? totalCost(record.usage, options.prices) : null;
      Object.assign(record, acceptance(record));
      update();
      console.log(
        name,
        JSON.stringify({
          reward: record.reward,
          stopReason: record.stopReason,
          calls: record.calls,
          delivered: record.delivered,
          delegated: record.delegated,
          success: record.success,
          error: record.error,
        }),
      );
    }
  }
  if (records.some((r) => r.error)) process.exitCode = 1;
  console.log("Report", join(directory, "report.json"));
  return report;
}

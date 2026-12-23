import { isDeepStrictEqual } from "node:util";
import { dirname, resolve } from "node:path";
import { existsSync } from "node:fs";
import { read } from "./profiles.mjs";
import { verifierMetrics } from "./tasks.mjs";
import { summarize } from "./experiment.mjs";
import { limitsObserved, taskEvidence } from "./evidence.mjs";

// Reclassify older records from their evidence. A full relay was not necessarily a blocked relay.
function normalize(report) {
  return report.records.map((record) => {
    const limit = record.requestLimit === undefined ? report.requestLimit : record.requestLimit;
    const requests = record.requests;
    const blocked =
      requests?.blocked ?? (limit != null && requests?.requested > limit ? requests.requested - limit : 0);
    return {
      ...record,
      ...limitsObserved({ ...record, requests: { ...requests, blocked } }),
      ...taskEvidence(record.usage),
    };
  });
}

function taskSet(rows) {
  if (!rows.length || rows.some((r) => !r.taskChecksum || !["finished", "error"].includes(r.status)))
    throw Error("Expected completed trials with task checksums");
  const counts = new Map();
  for (const { task, taskChecksum } of rows) {
    const key = JSON.stringify([task, taskChecksum]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (new Set(counts.values()).size !== 1) throw Error("Expected equal repetitions per task");
  return [...counts.keys()].sort();
}

function difference(reference, candidate) {
  const output = {};
  for (const [key, base] of Object.entries(reference)) {
    if (key.endsWith("Rate") && typeof base === "number") output[key] = candidate[key] - base;
    if (base?.mean !== undefined) {
      const value = candidate[key];
      output[key] =
        base.count === reference.planned && value.count === candidate.planned ? value.mean - base.mean : null;
    }
  }
  return output;
}

export function compare(reference, candidate) {
  for (const key of ["mode", "model", "reasoningEffort", "profile", "harbor", "acp", "prices"]) {
    if (!isDeepStrictEqual(reference[key], candidate[key])) throw Error("Reports differ in " + key);
  }
  const rows = normalize(reference).filter((row) => row.variant === "G");
  const cases = taskSet(rows);
  const baseline = summarize(rows).G;
  const candidates = normalize(candidate);
  if (!candidates.length) throw Error("Missing candidate trials");
  const variants = summarize(candidates);
  const changeFromG = {};
  for (const [key, summary] of Object.entries(variants)) {
    const selected = candidates.filter((row) => row.variant === key);
    if (!isDeepStrictEqual(cases, taskSet(selected))) throw Error("Reports differ in task identity or checksum");
    changeFromG[key] = difference(baseline, summary);
  }
  return { baseline, variants, changeFromG };
}

function load(file) {
  const report = read(file);
  for (const row of report.records) {
    if (row.checksTotal !== undefined || !row.trial) continue;
    const dir = [row.variant + "-" + row.task + "-" + row.repetition, ...row.trial.split(/[\\/]/u)];
    if (!dir.every((name) => /^[a-zA-Z0-9_-]+$/u.test(name))) continue;
    const details = resolve(dirname(file), ...dir, "verifier/reward-details.json");
    if (existsSync(details)) Object.assign(row, verifierMetrics(row.task, read(details)));
  }
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [baseline, candidate] = process.argv.slice(2);
  if (!baseline || !candidate) throw Error("Pass the G report.json followed by the candidate report.json");
  console.log(JSON.stringify(compare(load(baseline), load(candidate)), null, 2));
}

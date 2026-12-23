import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { defaultSubagentConfiguration } from "../../packages/coordination/dist/delegation/subagents.js";
import * as accounting from "../../packages/coordination/dist/shared-budget-types.js";

const id = process.argv[2];
if (!/^[0-9a-f]{32}$/u.test(id)) throw Error("Invalid build ID");
const work = resolve(".test-output/terminal-bench");
const build = resolve(work, "builds", id);
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const sub = defaultSubagentConfiguration();
const schema = JSON.parse(readFileSync("apps/maybecode/src/config-schema.json", "utf8"));
const source = {
  id,
  base: readFileSync(resolve(build, "base"), "utf8").trim(),
  sha256: createHash("sha256")
    .update(readFileSync(resolve(build, "runtime.tar")))
    .digest("hex"),
  commit: git("rev-parse", "HEAD"),
  dirty: Boolean(git("status", "--porcelain")),
  version: JSON.parse(readFileSync("apps/maybecode/package.json", "utf8")).version,
  defaults: {
    mainSteps: schema.properties.maxSteps?.default,
    guidance: sub.guidance,
    workerMessaging: sub.roles.find((role) => role.name === "worker")?.messaging === true,
    limits: sub.limits,
    runBudget: sub.runBudget,
    maxModelCalls: sub.maxModelCalls,
    journalMaxCalls: accounting.MAX_JOURNAL_CALLS,
    maxTotalTokens: sub.maxTotalTokens ?? null,
    maxCostUsd: sub.maxCostUsd ?? null,
    reservationCostUsd: sub.reservationCostUsd ?? null,
    reserveMainCostUsd: sub.reserveMainCostUsd ?? 0,
    reservationTokens: sub.reservationTokens,
    reserveMainCalls: sub.reserveMainCalls ?? 0,
    reserveMainTokens: sub.reserveMainTokens ?? 0,
    reserveMainDurationMs: sub.reserveMainDurationMs ?? 0,
    defaultBudget: sub.defaultBudget ?? null,
    scheduling: sub.scheduling ?? null,
  },
};
writeFileSync(resolve(build, "source.json"), JSON.stringify(source, null, 2) + "\n");
writeFileSync(resolve(work, "current"), id + "\n");
console.log(source);

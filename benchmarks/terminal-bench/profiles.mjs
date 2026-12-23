import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const root = resolve(import.meta.dirname, "../..");
export const work = join(root, ".test-output", "terminal-bench");
export const suite = "sound-change-cascade";
export const variants = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L"];
const shared = ["G", "H", "I", "J", "K"];
const expanded = ["I", "J", "K"];
export const fixtureName = "scripted-transport";
export const read = (path) => JSON.parse(readFileSync(path, "utf8"));
export const hash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

export function options(args, tasks, mini = false) {
  const { values } = parseArgs({
    args,
    options: {
      variants: { type: "string", default: "D" },
      tasks: { type: "string", default: tasks[0] },
      repeat: { type: "string", default: "1" },
      profile: { type: "string" },
      prices: { type: "string" },
      "request-limit": { type: "string" },
      "shared-calls": { type: "string" },
      ...(!mini ? { "agent-timeout-seconds": { type: "string" } } : {}),
      ...(mini ? { live: { type: "boolean", default: false } } : {}),
    },
  });
  function selection(value, allowed) {
    const requested = value.split(",");
    if (new Set(requested).size !== requested.length || !requested.every((v) => allowed.includes(v)))
      throw Error("Select distinct items from " + allowed.join(","));
    return requested;
  }
  if (!/^[1-9]\d?$/u.test(values.repeat)) throw Error("--repeat must be an integer in 1..99");
  const live = !mini || values.live;
  const selectedVariants = selection(values.variants, variants);
  const selectedTasks = selection(values.tasks, tasks);
  if (
    selectedTasks.includes("handoff") &&
    (!live || selectedVariants.some((id) => !["E", "F", ...shared].includes(id)))
  )
    throw Error("handoff requires --live and delegation-enabled variants E through K");
  function limit(key, disabled, max = Number.MAX_SAFE_INTEGER) {
    const value = values[key];
    if (value === undefined) return undefined;
    if (value === disabled) return null;
    if (!/^[1-9]\d*$/u.test(value) || Number(value) > max)
      throw Error(`--${key} must be a positive integer up to ${max} or ${disabled}`);
    return Number(value);
  }
  const requestLimit = limit("request-limit", "off");
  const sharedCalls = limit("shared-calls", "off");
  const agentTimeoutSeconds = limit("agent-timeout-seconds", "official");
  if (sharedCalls !== undefined && selectedVariants.some((id) => !shared.includes(id)))
    throw Error("--shared-calls requires variants G through K");
  for (const id of selectedVariants) settings(id, { sharedCalls });
  const profile = live ? (values.profile ?? read(join(homedir(), ".may/config.json")).defaultModel) : fixtureName;
  if (typeof profile !== "string" || !profile) throw Error("Select a model with --profile");
  return {
    live,
    profile,
    variants: selectedVariants,
    tasks: selectedTasks,
    requestLimit,
    sharedCalls,
    agentTimeoutSeconds,
    repeat: Number(values.repeat),
    prices: values.prices ? read(values.prices) : undefined,
  };
}

export function settings(id, { sharedCalls } = {}) {
  if (!variants.includes(id)) throw Error("Unknown variant");
  if (id === "A" || id === "E") return { git: false, ...(id === "A" ? { subagents: false } : {}) };
  const longer = expanded.includes(id);
  const maxModelCalls = sharedCalls === undefined ? (id === "G" ? 100 : 180) : sharedCalls;
  const reserveMainCalls = longer ? 12 : 8;
  if (shared.includes(id) && maxModelCalls !== null && maxModelCalls <= reserveMainCalls)
    throw Error(`--shared-calls must exceed ${reserveMainCalls} reserved calls for ${id}`);
  const delegation = {
    maxModelCalls,
    ...(maxModelCalls === null ? {} : { reserveMainCalls }),
    reserveMainDurationMs: 120000,
    ...(longer
      ? {
          limits: { maxDurationMs: 1800000, ...(id === "K" ? { maxConcurrent: 3, maxDepth: 2 } : {}) },
          runBudget: { maxSteps: 64, maxModelCalls: 64, maxDurationMs: 750000, maxToolCalls: 128 },
        }
      : {}),
    ...(["J", "K"].includes(id)
      ? { defaultBudget: { softModelCalls: 24, finalizeMultiplier: 1.5, warningThresholds: [0.5, 0.25, 0.1] } }
      : {}),
    ...(id === "K"
      ? { scheduling: { admission: "adaptive", waitPolicy: "batch", batchWindowMs: 5000, strategy: "auto" } }
      : {}),
  };
  return {
    git: false,
    maxSteps: id === "L" ? 180 : longer ? 80 : ["F", "G", "H"].includes(id) ? 32 : 64,
    budgetAwareness: !["B", "F"].includes(id),
    delivery: !["B", "C", "F"].includes(id),
    subagents: shared.includes(id) ? delegation : id === "F" ? {} : false,
  };
}

// Resolve each trial before connecting the relay so even pending trials retain their intended limits.
export function plan(id, options, source, task) {
  const config = settings(id, options);
  const defaults = source.defaults;
  const sub = config.subagents;
  const relay =
    options.requestLimit === undefined ? (["H", ...expanded, "L"].includes(id) ? 180 : 100) : options.requestLimit;
  const local = options.agentTimeoutSeconds === undefined ? 1800 : options.agentTimeoutSeconds;
  const official = task?.officialAgentTimeoutSeconds;
  const seconds = task ? (local === null ? official : Math.min(official, local)) : 300;
  const limit = (value, source) => ({ value, source });
  const configured = (value, fallback) =>
    value !== undefined
      ? limit(value, "variant")
      : fallback !== undefined
        ? limit(fallback, "build")
        : limit(null, "unknown");
  const request =
    sub === false
      ? null
      : {
          guidance: configured(sub?.guidance, defaults?.guidance),
          workerMessaging: configured(sub?.roles?.worker?.messaging, defaults?.workerMessaging),
          maxModelCalls:
            options.sharedCalls !== undefined
              ? limit(sub.maxModelCalls, "--shared-calls")
              : configured(sub?.maxModelCalls, defaults?.maxModelCalls),
          maxTotalTokens: configured(sub?.maxTotalTokens, defaults?.maxTotalTokens),
          journalMaxCalls: configured(undefined, defaults?.journalMaxCalls),
          maxCostUsd: configured(sub?.maxCostUsd, defaults?.maxCostUsd),
          reservationCostUsd: configured(sub?.reservationCostUsd, defaults?.reservationCostUsd),
          reserveMainCostUsd: configured(sub?.reserveMainCostUsd, defaults?.reserveMainCostUsd),
          reservationTokens: configured(sub?.reservationTokens, defaults?.reservationTokens),
          limits: Object.fromEntries(
            Object.keys({ ...defaults?.limits, ...sub?.limits }).map((key) => [
              key,
              configured(sub?.limits?.[key], defaults?.limits?.[key]),
            ]),
          ),
          reserveMainCalls: configured(sub?.reserveMainCalls, defaults?.reserveMainCalls),
          reserveMainDurationMs: configured(sub?.reserveMainDurationMs, defaults?.reserveMainDurationMs),
          reserveMainTokens: configured(sub?.reserveMainTokens, defaults?.reserveMainTokens),
          childRun: configured(sub?.runBudget, defaults?.runBudget),
          defaultBudget: configured(sub?.defaultBudget, defaults?.defaultBudget),
          scheduling: configured(sub?.scheduling, defaults?.scheduling),
        };
  return {
    ...task,
    settings: config,
    requestLimit: relay,
    agentTimeoutSeconds: seconds,
    limits: {
      relayRequests: limit(relay, options.requestLimit === undefined ? "variant" : "--request-limit"),
      localAgentSeconds: task
        ? limit(local, options.agentTimeoutSeconds === undefined ? "harness" : "--agent-timeout-seconds")
        : limit(300, "mini"),
      agentSeconds: limit(seconds, !task ? "mini" : seconds === official ? "task.toml" : "localAgentSeconds"),
      mainSteps: configured(config.maxSteps, defaults?.mainSteps),
      request,
    },
  };
}

export function runtime(baseline = false) {
  const id = baseline
    ? (process.env.MAY_TB_BASELINE ?? readFileSync(join(work, "baseline"), "utf8").trim())
    : readFileSync(join(work, "current"), "utf8").trim();
  if (!/^[a-f0-9]{32}$/u.test(id)) throw Error("Invalid build ID");
  const directory = join(work, "builds", id);
  const source = read(join(directory, "source.json"));
  const archive = join(directory, "runtime.tar");
  if (source.id !== id || hash(archive) !== source.sha256 || !/^[a-zA-Z0-9_-]+$/u.test(source.base))
    throw Error("Build manifest mismatch");
  return { source, archive };
}

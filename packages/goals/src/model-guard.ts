import { randomUUID } from "node:crypto";
import { MayError } from "@sortedyuan/may/core";
import {
  omitUndefined,
  resolveUsageTotals,
  type Model,
  type ModelRequest,
  type ModelStreamOptions,
  type Usage,
} from "@sortedyuan/may/core";
import type { GoalModelOptions, GoalState } from "./types.js";

/** @experimental */
export class GoalLimitError extends MayError<"GOAL_LIMIT_EXCEEDED"> {
  constructor(message: string, options?: ErrorOptions) {
    super("GOAL_LIMIT_EXCEEDED", message, options);
  }
}

export function checkGoalLimits(state: GoalState, runs = true): void {
  if (runs && state.budget.maxRuns !== undefined && state.usage.runs >= state.budget.maxRuns)
    throw new GoalLimitError("Goal run budget exhausted");
  if (state.budget.maxDurationMs !== undefined && state.usage.elapsedMs >= state.budget.maxDurationMs)
    throw new GoalLimitError("Goal duration budget exhausted");
  if (state.budget.maxTotalTokens !== undefined && state.usage.totalTokens >= state.budget.maxTotalTokens)
    throw new GoalLimitError("Goal token budget exhausted");
}

interface GoalModelAccess {
  readonly controller: () => AbortController | undefined;
  readonly state: () => GoalState;
  readonly change: (update: (state: GoalState) => GoalState) => Promise<void>;
  readonly storageError: () => unknown;
  readonly currentRequest: (request: ModelRequest, signal: AbortSignal) => ModelRequest;
}

export function wrapGoalModel(model: Model, goal: GoalModelAccess, wrapperOptions: GoalModelOptions): Model {
  const prepare = (request: ModelRequest, options: ModelStreamOptions, controller = goal.controller()) => {
    if (controller === undefined) return { request, options };
    const signal = AbortSignal.any([options.signal, controller.signal]);
    signal.throwIfAborted();
    return {
      request:
        options.runId === undefined || wrapperOptions.includeInstructions === false
          ? request
          : goal.currentRequest(request, options.signal),
      options: { ...options, signal },
    };
  };

  return {
    get limits() {
      return model.limits;
    },
    get reportsAttempts() {
      return model.reportsAttempts;
    },
    get supportsRequestRecording() {
      return model.supportsRequestRecording === true;
    },
    get configuration() {
      return model.configuration;
    },
    get capabilityVersion() {
      return model.capabilityVersion;
    },
    get contextCompactor(): Model["contextCompactor"] {
      const compactor = model.contextCompactor;
      if (compactor === undefined) return undefined;
      return {
        name: compactor.name,
        async compact(snapshot, options) {
          const controller = goal.controller();
          if (controller !== undefined && goal.state().budget.maxTotalTokens !== undefined) {
            const error = new Error("Native context compaction does not report token usage for goal accounting");
            controller.abort(error);
            throw error;
          }
          return compactor.compact(snapshot, options);
        },
      };
    },
    async preflight(request, options) {
      const prepared = prepare(request, options);
      await model.preflight?.(prepared.request, prepared.options);
      prepared.options.signal.throwIfAborted();
    },
    async *stream(request, options) {
      const controller = goal.controller();
      if (controller === undefined) {
        yield* model.stream(request, options);
        return;
      }
      const prepared = prepare(request, options, controller);
      const { signal } = prepared.options;
      await model.preflight?.(prepared.request, prepared.options);
      signal.throwIfAborted();
      const id = randomUUID();
      await goal.change((state) => {
        checkGoalLimits(state, false);
        if (state.calls.length >= 10_000) throw new GoalLimitError("Goal model call limit reached (10000)");
        return { ...state, calls: [...state.calls, omitUndefined({ id, status: "pending", runId: options.runId })] };
      });
      let settled = false;
      try {
        signal.throwIfAborted();
        for await (const event of model.stream(prepared.request, prepared.options)) {
          if (event.type === "retrying") {
            await goal.change((state) => {
              if (state.calls.length >= 10_000) throw new GoalLimitError("Goal model call limit reached (10000)");
              const baseRetryId = `${id}:retry:${event.attempt}`;
              const retryId = state.calls.some((call) => call.id === baseRetryId)
                ? `${baseRetryId}:${randomUUID()}`
                : baseRetryId;
              return {
                ...state,
                calls: [...state.calls, { id: retryId, status: "unknown" }],
                usage: { ...state.usage, usageComplete: false },
              };
            });
            if (goal.state().budget.maxTotalTokens !== undefined)
              throw new Error(
                "A retried model request has unknown usage; inspect and reconcile it before continuing a token budget",
              );
          }
          if (event.type === "response.completed") {
            if (settled) throw new Error("Model returned multiple completed responses");
            const tokens = totalTokens(event.usage);
            await goal.change((state) => {
              const total = state.usage.totalTokens + (tokens ?? 0);
              if (!Number.isSafeInteger(total)) throw new Error("Goal token counter exceeds the safe integer limit");
              return {
                ...state,
                calls: state.calls.map((call) =>
                  call.id === id
                    ? { ...call, status: tokens === undefined ? "unknown" : "settled", ...omitUndefined({ tokens }) }
                    : call,
                ),
                usage: {
                  ...state.usage,
                  totalTokens: total,
                  usageComplete: state.usage.usageComplete && tokens !== undefined,
                },
              };
            });
            settled = true;
            const { budget, usage } = goal.state();
            if (tokens === undefined && budget.maxTotalTokens !== undefined)
              throw new Error("Model did not report usage required by the goal token budget");
            if (budget.maxTotalTokens !== undefined && usage.totalTokens > budget.maxTotalTokens)
              throw new GoalLimitError("Goal token budget exhausted");
          }
          yield event;
        }
        if (!settled) throw new Error("Model returned no completed response");
      } catch (error) {
        controller.abort(error);
        throw error;
      } finally {
        if (!settled && goal.storageError() === undefined)
          await goal.change((state) => ({
            ...state,
            calls: state.calls.map((call) => (call.id === id ? { ...call, status: "unknown" } : call)),
            usage: { ...state.usage, usageComplete: false },
          }));
      }
    },
  };
}

function totalTokens(usage: Usage | undefined): number | undefined {
  if (usage === undefined) return undefined;
  try {
    const totals = resolveUsageTotals(usage);
    return totals.complete ? totals.totalTokens : undefined;
  } catch {
    return undefined;
  }
}

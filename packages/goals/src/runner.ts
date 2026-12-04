import { setImmediate as nextTurn } from "node:timers/promises";
import { checkGoalLimits, GoalLimitError } from "./model-guard.js";
import { goalText } from "./state.js";
import type { GoalAgent, GoalOptions, GoalRun, GoalRunOutcome, GoalState } from "./types.js";

interface GoalExecution {
  readonly controller: AbortController;
  requestedStop?: "paused" | "cancelled";
  currentRun?: GoalRun | undefined;
  lastTick: number;
}

interface GoalRunnerOptions {
  readonly state: () => GoalState;
  readonly change: (update: (state: GoalState) => GoalState) => Promise<void>;
  readonly storageError: () => unknown;
  readonly settled: () => void;
  readonly verify: GoalOptions["verify"];
}

export class GoalRunner {
  private active: GoalExecution | undefined;
  private execution: Promise<void> = Promise.resolve();

  constructor(private readonly options: GoalRunnerOptions) {}

  get controller(): AbortController | undefined {
    return this.active?.controller;
  }

  wait(): Promise<void> {
    return this.execution;
  }

  interrupt(reason: string): boolean {
    const active = this.active;
    if (active === undefined) return false;
    active.requestedStop ??= "paused";
    active.controller.abort(normalizeGoalReason(reason, "Paused by user"));
    return true;
  }

  cancel(): boolean {
    const active = this.active;
    if (active === undefined) return false;
    active.requestedStop = "cancelled";
    active.controller.abort("Goal cancelled by user");
    return true;
  }

  elapsed(now: number): number {
    const active = this.active;
    if (active === undefined) return 0;
    const elapsed = Math.max(0, now - active.lastTick);
    active.lastTick = now;
    return elapsed;
  }

  launch(agent: GoalAgent, prepare: () => Promise<void>, first: boolean): Promise<GoalState> {
    const controller = new AbortController();
    const active: GoalExecution = { controller, lastTick: Date.now() };
    this.active = active;
    controller.signal.addEventListener(
      "abort",
      () => {
        const reason = controller.signal.reason;
        active.currentRun?.cancel(reason instanceof Error ? reason.message : String(reason));
      },
      { once: true },
    );
    return new Promise<GoalState>((started, failed) => {
      this.execution = (async () => {
        try {
          await prepare();
          started(structuredClone(this.options.state()));
          await this.execute(agent, first, active);
        } catch (error) {
          failed(error);
          throw error;
        } finally {
          this.active = undefined;
          this.options.settled();
        }
      })();
      void this.execution.catch(() => undefined);
    });
  }

  private async execute(agent: GoalAgent, first: boolean, active: GoalExecution): Promise<void> {
    const { controller } = active;
    const { signal } = controller;
    const { state, change, storageError, verify } = this.options;
    const { budget, usage } = state();
    const timer =
      budget.maxDurationMs === undefined
        ? undefined
        : setTimeout(
            () => controller.abort(new GoalLimitError("Goal duration budget exhausted")),
            Math.max(1, budget.maxDurationMs - usage.elapsedMs),
          );
    try {
      while (true) {
        signal.throwIfAborted();
        await change((current) => {
          checkGoalLimits(current);
          return { ...current, usage: { ...current.usage, runs: current.usage.runs + 1 } };
        });
        if (signal.aborted) {
          await change((current) => ({ ...current, usage: { ...current.usage, runs: current.usage.runs - 1 } }));
        }
        signal.throwIfAborted();
        const options = { signal, shouldYield: () => state().report !== undefined };
        const run = first
          ? await agent.submit({ ...options, input: state().objective })
          : await agent.continue(options);
        first = false;
        active.currentRun = run;
        void run.result.catch(() => undefined);
        if (signal.aborted) {
          const reason = signal.reason;
          run.cancel(reason instanceof Error ? reason.message : String(reason));
        }
        let finalization: Promise<void> | undefined;
        const finalize = (outcome: GoalRunOutcome) =>
          (finalization ??= Promise.resolve().then(() => run.finalize?.(outcome)));
        try {
          try {
            await change((current) => ({ ...current, runIds: [...current.runIds, run.id] }));
          } catch (error) {
            run.cancel("Goal state could not be saved");
            await run.result.catch(() => undefined);
            throw error;
          }
          await run.result;
          signal.throwIfAborted();
          const report = state().report;
          if (report?.status === "blocked") {
            await change((current) => ({ ...current, status: "blocked", reason: report.evidence }));
            await finalize("failed");
            return;
          }
          if (report !== undefined) {
            const verified = await verify?.(structuredClone(state()), signal);
            signal.throwIfAborted();
            if (verified && !verified.completed) {
              const evidence = goalText(verified.evidence, "verification evidence");
              await change((current) => {
                const { report: _report, ...rest } = current;
                return { ...rest, progress: evidence };
              });
              await finalize("continued");
              await nextTurn();
              continue;
            }
            const evidence = goalText(verified?.evidence ?? report.evidence, "completion evidence");
            await change((current) => ({
              ...current,
              status: "completed",
              completion: { source: verified ? "verifier" : "model", evidence },
            }));
            await finalize("completed");
            return;
          }
          await finalize("continued");
        } catch (error) {
          try {
            await finalize(signal.aborted ? "cancelled" : "failed");
          } catch (finalizationError) {
            if (finalizationError !== error)
              throw new AggregateError([error, finalizationError], "Goal execution and host finalization failed", {
                cause: error,
              });
          }
          throw error;
        } finally {
          active.currentRun = undefined;
        }
        await nextTurn();
      }
    } catch (caught) {
      const error = signal.aborted ? signal.reason : caught;
      const persistenceFailure = storageError();
      if (persistenceFailure !== undefined) throw persistenceFailure;
      const status = active.requestedStop ?? (error instanceof GoalLimitError ? "budget_exhausted" : "failed");
      await change((current) => ({
        ...current,
        status,
        reason: normalizeGoalReason(error, "Goal execution failed"),
      }));
    } finally {
      clearTimeout(timer);
    }
  }
}

function normalizeGoalReason(value: unknown, fallback: string): string {
  const raw = typeof value === "string" ? value : value instanceof Error ? value.message : String(value);
  const trimmed = raw.trim();
  if (trimmed === "") return fallback;
  const bounded = trimmed.slice(0, 32_768).trim();
  return bounded === "" ? fallback : bounded;
}

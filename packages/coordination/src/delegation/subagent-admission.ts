import { AsyncStateSerializer, MayError, omitUndefined } from "@sortedyuan/may/core";
import type {
  CoordinationTask,
  ModelReservation,
  SharedBudgetTotals,
  TaskExecutionContext,
  TaskSpec,
} from "../index.js";
import { exceedsUsd, MAX_JOURNAL_CALLS } from "../shared-budget-types.js";
import { MAIN_TASK_ID } from "./subagent-constants.js";
import { normalizeRelative } from "./subagent-path.js";
import type { SubagentConfiguration } from "./subagents.js";

interface RequestLedger {
  totals(): Promise<SharedBudgetTotals>;
}

interface Hold {
  readonly modelCalls: number;
  readonly totalTokens: number;
  readonly costUsd: number;
}

const noHold: Hold = { modelCalls: 0, totalTokens: 0, costUsd: 0 };

const reasons = {
  DELEGATION_BUDGET_BLOCKED: "shared usage is blocked",
  DELEGATION_STORAGE_FULL: "the local budget journal is full",
  DELEGATION_NO_TIME: "no time remains outside the delivery reserve",
  DELEGATION_NO_CALLS: "insufficient model calls after holds",
  DELEGATION_NO_TOKENS: "insufficient tokens after holds",
  DELEGATION_NO_COST: "insufficient USD after holds",
};

function concurrentAssignments(all: readonly CoordinationTask[], parent: string, background: boolean) {
  return all.filter(
    (task) =>
      (task.id !== parent || background) &&
      (task.status === "running" ||
        task.status === "queued" ||
        task.status === "cancelling" ||
        (task.status === "waiting" && task.waitForMessages)),
  );
}

function conflictingWork(task: TaskSpec, others: readonly TaskSpec[]): string | undefined {
  const input = (spec: TaskSpec) => spec.input.trim().replace(/\s+/gu, " ");
  const scope = (spec: TaskSpec) => spec.files?.map(normalizeRelative).sort();
  const files = scope(task);
  for (const other of others) {
    const existing = scope(other);
    if (input(other) === input(task) && JSON.stringify(existing) === JSON.stringify(files))
      return "Duplicate work already assigned to " + other.id;
    if (files?.length === 0 || existing?.length === 0) continue;
    if (!files || !existing || files.some((file) => existing.includes(file)))
      return "Overlapping write scope with " + other.id + ". Declare disjoint files or use [] for read-only work.";
  }
}

// Live holds are not provider attempts. Only an actual claim reaches the durable journal.
export class DelegationAdmission {
  readonly serial = new AsyncStateSerializer();
  /** Earliest turn whose terminal event is allowed to release each unclaimed hold. */
  private readonly pending = new Map<string, number>();
  private readonly started = new Map<string, number>();
  private readonly samples = new Map<string, { count: number; calls: number; duration: number }>();

  constructor(
    private readonly ledger: RequestLedger,
    private readonly config: SubagentConfiguration,
    private readonly clock: { readonly remainingMs: number },
    private readonly tasks: () => readonly CoordinationTask[],
  ) {}

  observe(tasks: readonly CoordinationTask[]): void {
    for (const task of tasks) {
      if (task.status === "running" && !this.started.has(task.id)) this.started.set(task.id, this.clock.remainingMs);
      if (task.status === "queued" || task.status === "running" || task.status === "cancelling") continue;
      const start = this.started.get(task.id);
      this.started.delete(task.id);
      // A completed stage can acquire another hold while the continuation is being
      // committed. Unrelated snapshots still carry the previous completed stage.
      if (task.status === "waiting") continue;
      if ((task.turn ?? 0) >= (this.pending.get(task.id) ?? 0)) this.pending.delete(task.id);
      if (task.status !== "completed" || start === undefined || task.id === MAIN_TASK_ID) continue;
      const sample = this.samples.get(task.agent) ?? { count: 0, calls: 0, duration: 0 };
      sample.count++;
      sample.duration += Math.max(0, start - this.clock.remainingMs);
      sample.calls += task.output?.budget?.modelCalls ?? 1;
      this.samples.set(task.agent, sample);
    }
  }

  private retained(caller?: string, parent?: string) {
    const config = this.config;
    const main = caller === MAIN_TASK_ID;
    const waiting = this.pending.has(MAIN_TASK_ID) || parent === MAIN_TASK_ID;
    let children = this.pending.size - Number(this.pending.has(MAIN_TASK_ID));
    if (caller && !main && this.pending.has(caller)) children--;
    if (parent && parent !== MAIN_TASK_ID && !this.pending.has(parent)) children++;
    const hold = (perCall: number, reserve = 0) =>
      children * perCall + (main ? 0 : Math.max(waiting ? perCall : 0, reserve));
    return {
      children,
      main: waiting,
      modelCalls: hold(1, config.reserveMainCalls),
      totalTokens: config.maxTotalTokens === undefined ? 0 : hold(config.reservationTokens, config.reserveMainTokens),
      costUsd: hold(config.reservationCostUsd ?? 0, config.reserveMainCostUsd),
    };
  }

  // This runs inside serial immediately before the journal transaction, so no batch
  // can observe an interval between releasing a hold and reserving its real attempt.
  claim(child?: string): Partial<ModelReservation> {
    const caller = child ?? MAIN_TASK_ID;
    this.pending.delete(caller);
    const hold = this.retained(caller);
    return omitUndefined({
      retainModelCalls: hold.modelCalls,
      retainTokens: hold.totalTokens || undefined,
      retainCostUsd: hold.costUsd || undefined,
    });
  }

  private unavailable(totals: SharedBudgetTotals, hold: Hold, ms: number, calls: number) {
    const config = this.config;
    if (totals.blocked) return "DELEGATION_BUDGET_BLOCKED";
    if (ms <= 0) return "DELEGATION_NO_TIME";
    const needed = totals.modelCalls + hold.modelCalls + calls;
    if (needed > MAX_JOURNAL_CALLS) return "DELEGATION_STORAGE_FULL";
    if (config.maxModelCalls !== null && needed > config.maxModelCalls) return "DELEGATION_NO_CALLS";
    if (
      config.maxTotalTokens !== undefined &&
      totals.totalTokens + hold.totalTokens + calls * config.reservationTokens > config.maxTotalTokens
    )
      return "DELEGATION_NO_TOKENS";
    if (
      config.maxCostUsd !== undefined &&
      exceedsUsd(totals.costUsd + hold.costUsd + calls * (config.reservationCostUsd ?? 0), config.maxCostUsd)
    )
      return "DELEGATION_NO_COST";
  }

  private childMs(ms: number): number {
    return Math.max(0, ms - (this.config.reserveMainDurationMs ?? 0));
  }

  capacity(totals: SharedBudgetTotals, caller = MAIN_TASK_ID) {
    const config = this.config;
    const ms = this.clock.remainingMs;
    const childMs = this.childMs(ms);
    const view = (hold: Hold, remainingMs: number) =>
      omitUndefined({
        remainingMs,
        remainingCalls:
          config.maxModelCalls === null
            ? undefined
            : Math.max(0, config.maxModelCalls - totals.modelCalls - hold.modelCalls),
        remainingTokens:
          config.maxTotalTokens === undefined
            ? undefined
            : Math.max(0, config.maxTotalTokens - totals.totalTokens - hold.totalTokens),
        remainingCostUsd:
          config.maxCostUsd === undefined ? undefined : Math.max(0, config.maxCostUsd - totals.costUsd - hold.costUsd),
        canCall: !this.unavailable(totals, hold, remainingMs, 1),
      });
    const main = view(this.retained(MAIN_TASK_ID), ms);
    const holds = this.retained();
    const usable = this.retained(caller);
    const delegated = this.retained(undefined, caller);
    const children = this.tasks().filter((task) => task.id !== MAIN_TASK_ID);
    return {
      ...(caller === MAIN_TASK_ID ? main : view(usable, childMs)),
      main,
      shared: view(noHold, ms),
      child: view(holds, childMs),
      delegation: view(delegated, childMs),
      holds,
      activeChildren: children.filter((task) => task.status === "running" || task.status === "cancelling").length,
      queuedChildren: children.filter((task) => task.status === "queued").length,
      finalAttempt: !!this.unavailable(totals, usable, caller === MAIN_TASK_ID ? ms : childMs, 2),
      // A model choosing a delegation tool spends its own attempt before creating the batch.
      canDelegateAfterAttempt: !this.unavailable(totals, delegated, childMs, 2),
    };
  }

  private get adaptive(): boolean {
    const policy = this.config.scheduling;
    return policy?.admission === "adaptive" || (policy?.admission === undefined && policy?.strategy === "auto");
  }

  private estimate(agent: string) {
    const sample = this.samples.get(agent);
    const role = this.config.roles.find((item) => item.name === agent);
    const target = role?.budget ?? this.config.defaultBudget;
    return {
      calls: sample ? Math.ceil(sample.calls / sample.count) : (target?.softModelCalls ?? 1),
      ms: sample ? Math.ceil(sample.duration / sample.count) : 0,
    };
  }

  // The scheduler owns its serializer here. Do not wait for the admission serializer
  // while a concurrent admission might be waiting for the scheduler to commit.
  async checkDispatch(task: CoordinationTask): Promise<string | undefined> {
    if (task.id === MAIN_TASK_ID) return;
    const totals = await this.ledger.totals();
    const ms = this.childMs(this.clock.remainingMs);
    const code = this.unavailable(totals, this.retained(task.id), ms, 1);
    if (code) return code + ": " + reasons[code];
    if (this.adaptive && this.estimate(task.agent).ms > ms)
      return "DELEGATION_NO_TIME: observed task duration exceeds the remaining work window";
  }

  private refused(code: string, detail: string) {
    return new MayError(
      code,
      "Delegation refused before creating tasks: " + detail + ". Finish directly with available results.",
    );
  }

  private async protect<T>(parent: string, children: readonly string[], operation: () => Promise<T>): Promise<T> {
    const added = [parent, ...children].filter((id) => !this.pending.has(id));
    const current = this.tasks();
    for (const id of added) {
      const task = current.find((entry) => entry.id === id);
      this.pending.set(id, (task?.turn ?? 0) + Number(task?.status === "completed"));
    }
    try {
      return await operation();
    } catch (error) {
      for (const id of added) this.pending.delete(id);
      throw error;
    }
  }

  private async resume(
    context: TaskExecutionContext,
    parent: string,
    children: readonly string[],
    operation: () => Promise<void>,
  ) {
    const totals = await this.ledger.totals();
    context.signal.throwIfAborted();
    if (this.config.scheduling?.strategy && children.length) {
      const all = this.tasks();
      const parallel = concurrentAssignments(all, parent, false).filter((task) => task.id !== MAIN_TASK_ID);
      for (const id of children) {
        const child = all.find((task) => task.id === id && task.parentTaskId === parent);
        if (child?.status !== "completed" || !child.output?.partial) continue;
        const conflict = conflictingWork(child, parallel);
        if (conflict) throw this.refused("DELEGATION_CONFLICT", conflict);
      }
    }
    const ms = this.clock.remainingMs;
    const code =
      parent === MAIN_TASK_ID && !children.length
        ? this.unavailable(totals, this.retained(parent), ms, 1)
        : this.unavailable(totals, this.retained(undefined, parent), this.childMs(ms), children.length);
    if (code) throw this.refused(code, reasons[code]);
    await this.protect(parent, children, operation);
  }

  bind(context: TaskExecutionContext, parent: string): TaskExecutionContext {
    const { delegate, waitForDelegatedTasks, continueDelegatedTask, waitForMessages } = context;
    return {
      ...context,
      ...(waitForMessages && {
        waitForMessages: (command) =>
          this.serial.run(() => this.resume(context, parent, [], () => waitForMessages(command))),
      }),
      ...(waitForDelegatedTasks && {
        waitForDelegatedTasks: (command, ids, options) =>
          this.serial.run(() => this.resume(context, parent, [], () => waitForDelegatedTasks(command, ids, options))),
      }),
      ...(continueDelegatedTask && {
        continueDelegatedTask: (command, id, input) =>
          this.serial.run(() => this.resume(context, parent, [id], () => continueDelegatedTask(command, id, input))),
      }),
      ...(delegate && {
        delegate: (command, tasks, options) =>
          this.serial.run(async () => {
            const totals = await this.ledger.totals();
            context.signal.throwIfAborted();
            const { accepted, deferred, rejected } = this.plan(parent, tasks, totals, !!options?.background);
            const receipt = accepted.length
              ? await this.protect(
                  parent,
                  accepted.map((task) => task.id),
                  () => delegate(command, accepted, options),
                )
              : { taskIds: [] };
            return {
              ...receipt,
              ...(deferred.length && { deferred }),
              ...(rejected.length && { rejected }),
            };
          }),
      }),
    };
  }

  private plan(parent: string, tasks: readonly TaskSpec[], totals: SharedBudgetTotals, background: boolean) {
    const accepted: TaskSpec[] = [];
    const deferred: { id: string; reason: string }[] = [];
    const rejected: { id: string; reason: string }[] = [];
    const all = this.tasks();
    const parallel = concurrentAssignments(all, parent, background);
    // A mailbox wait releases the execution slot but keeps its file assignments.
    const scheduled = parallel.filter((task) => task.status !== "waiting");
    const occupied = scheduled.filter((task) => task.id !== MAIN_TASK_ID && !this.pending.has(task.id)).length;
    const available = this.config.limits.maxConcurrent - scheduled.length;
    const hold = this.retained(undefined, parent);
    const ms = this.childMs(this.clock.remainingMs);
    let projected = occupied;
    for (const task of tasks) {
      const duplicate =
        this.adaptive && (all.some((entry) => entry.id === task.id) || accepted.some((entry) => entry.id === task.id));
      const conflict =
        this.config.scheduling?.strategy &&
        conflictingWork(task, [...parallel.filter((entry) => entry.id !== MAIN_TASK_ID), ...accepted]);
      const reason = duplicate ? "Task id already in use" : conflict;
      if (reason) {
        if (!this.adaptive) throw this.refused("DELEGATION_CONFLICT", reason);
        rejected.push({ id: task.id, reason });
        continue;
      }
      const code = this.unavailable(totals, hold, ms, accepted.length + 1);
      if (code) {
        if (!this.adaptive) throw this.refused(code, reasons[code]);
        rejected.push({ id: task.id, reason: code + ": " + reasons[code] });
        continue;
      }
      if (this.adaptive) {
        if (all.length + accepted.length >= this.config.limits.maxTasks) {
          rejected.push({ id: task.id, reason: "Request maxTasks reached" });
          continue;
        }
        const estimate = this.estimate(task.agent);
        if (estimate.ms > ms) {
          rejected.push({ id: task.id, reason: "Observed task duration exceeds remaining work window" });
          continue;
        }
        if (accepted.length >= available) {
          deferred.push({
            id: task.id,
            reason: "All execution slots are occupied or assigned. Retry after a child finishes.",
          });
          continue;
        }
        // Estimates influence fan-out only. The first feasible task can use a smaller
        // share and return partial work. Hard reservations remain per physical call.
        const tight = this.unavailable(totals, hold, ms, projected + estimate.calls);
        if (tight && projected > 0) {
          deferred.push({
            id: task.id,
            reason: "Insufficient estimated capacity for another active worker: " + reasons[tight],
          });
          continue;
        }
        projected += estimate.calls;
      }
      accepted.push(task);
    }
    return { accepted, deferred, rejected };
  }
}

export const admissions = new WeakMap<RequestLedger, DelegationAdmission>();

export function admissionFor(ledger: RequestLedger | undefined): DelegationAdmission {
  const policy = ledger && admissions.get(ledger);
  if (!policy) throw new Error("The request budget is closed");
  return policy;
}

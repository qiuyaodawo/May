import { admissionFor, admissions, DelegationAdmission } from "./subagent-admission.js";
import { randomUUID } from "node:crypto";
import type { AgentApplicationEvent } from "@sortedyuan/may";
import { BackgroundTaskGroup, RunCancelledError, omitUndefined, type RunResult } from "@sortedyuan/may/core";
import { CoordinationRuntime, sharedBudgetTotals, type CoordinationSnapshot, type CoordinationTask } from "../index.js";
import { RequestReport, failure, statusOf } from "./subagent-report.js";
import type { SessionSubmitOptions } from "@sortedyuan/may/session";
import type { DelegationRequest, DelegationRequestRun, DelegationRun, DelegationState } from "./delegation.js";
import type { SubagentFileGuard } from "./subagent-files.js";
import { SubagentRequestLedger } from "./subagent-budget.js";
import type { SharedBudgetTotals as SubagentBudgetTotals } from "../index.js";
import { MAIN_AGENT, MAIN_TASK_ID, MAX_INDEXED_REQUESTS, bounded } from "./subagent-constants.js";
import type { SubagentRequestHost, SubagentRequestPlan } from "./subagent-types.js";

interface MainRunRecord {
  readonly runId: string;
  readonly turn: number;
  readonly result: Promise<RunResult>;
  settled?: { readonly ok: true; readonly value: RunResult } | { readonly ok: false; readonly error: unknown };
}

/** 一次用户请求：主 Session、它的子任务与请求额度账本。 */
export class SubagentRequest {
  readonly requestId = `req-${randomUUID()}`;
  readonly stop = new AbortController();
  readonly run: DelegationRun;
  readonly report: RequestReport;
  state: DelegationState | undefined;
  settled: Promise<void> = Promise.resolve();
  runtime: CoordinationRuntime | undefined;
  ledger: SubagentRequestLedger | undefined;
  private totals: SubagentBudgetTotals = {
    modelCalls: 0,
    totalTokens: 0,
    costUsd: 0,
    blocked: false,
    usageComplete: true,
  };
  private budgetReason: string | undefined;
  /** 账本中每一次调用都按 provider 上报的 usage 结账时为 true。 */
  private usageComplete = true;
  private readonly guards = new Map<string, SubagentFileGuard>();
  private readonly previousFiles = new Map<string, readonly string[]>();
  private readonly records: MainRunRecord[] = [];
  private readonly startedAt = Date.now();
  private firstRunId: string | undefined;
  private resolveFirstRun!: (id: string) => void;
  private rejectFirstRun!: (error: unknown) => void;
  private readonly firstRun: Promise<string>;
  private resolveResult!: (result: RunResult) => void;
  private rejectResult!: (error: unknown) => void;
  private readonly result: Promise<RunResult>;
  private readonly outcomes: Promise<PromiseSettledResult<unknown>[]>;
  private settlement: Promise<PromiseSettledResult<void>[]> | undefined;
  private startup: Promise<void> | undefined;
  private relay: Promise<void> | undefined;
  private cancelCommands = 0;
  private cancelling: string | undefined;
  private failure: Error | undefined;
  private ended = false;
  private cancellingPromise: Promise<boolean> | undefined;
  private readonly background = new BackgroundTaskGroup();

  constructor(
    readonly host: SubagentRequestHost<SubagentRequest>,
    private readonly plan: SubagentRequestPlan,
    private readonly mode: "submit" | "continue",
  ) {
    this.report = new RequestReport(host.options.configuration, this.startedAt);
    this.firstRun = new Promise<string>((resolve, reject) => {
      this.resolveFirstRun = resolve;
      this.rejectFirstRun = reject;
    });
    this.result = new Promise<RunResult>((resolve, reject) => {
      this.resolveResult = resolve;
      this.rejectResult = reject;
    });
    this.outcomes = Promise.allSettled([this.firstRun, this.result]);
    const self = this;
    this.run = {
      get id(): string {
        return self.firstRunId ?? self.requestId;
      },
      requestId: this.requestId,
      result: this.result,
      cancel: (reason?: string) => {
        this.own(this.cancel(reason ?? "Cancelled by user"));
      },
      runs: () => this.mainRuns(),
    };
  }

  changedFiles(): Map<string, readonly string[]> {
    return new Map([...this.guards].map(([id, guard]) => [id, this.files(id, guard)]));
  }

  private files(id: string, guard: SubagentFileGuard) {
    return [...new Set([...(this.previousFiles.get(id) ?? []), ...guard.changedFiles()])];
  }

  registerGuard(taskId: string, guard: SubagentFileGuard): void {
    const previous = this.guards.get(taskId);
    if (previous) this.previousFiles.set(taskId, this.files(taskId, previous));
    this.guards.set(taskId, guard);
  }

  guard(taskId: string): SubagentFileGuard | undefined {
    return this.guards.get(taskId);
  }

  recordProgress(taskId: string, summary: string): void {
    this.report.progress.set(taskId, summary);
    this.refresh(this.runtime?.snapshot());
  }

  async currentStatus(taskId = MAIN_TASK_ID) {
    const admission = admissionFor(this.ledger);
    return admission.serial.run(async () => {
      await this.checkBudget();
      this.refresh(this.runtime?.snapshot());
      return { tasks: this.state?.tasks ?? [], totals: this.totals, capacity: admission.capacity(this.totals, taskId) };
    });
  }

  /** 一轮主会话的 submit 选项；身份与取消由 agent 负责。 */
  submitOptions(turn: { readonly first: boolean }): SessionSubmitOptions {
    if (this.budgetReason !== undefined) this.own(this.cancel(this.budgetReason));
    return omitUndefined({
      input: this.plan.input,
      runBudget: this.plan.runBudget,
      shouldYield: this.plan.shouldYield,
      signal: this.plan.signal,
      traceAttributes: {
        ...(this.plan.traceAttributes ?? {}),
        "may.request.id": this.requestId,
      },
    });
  }

  observeMainRun(runId: string, turn: number, result: Promise<RunResult>): void {
    const record: MainRunRecord = { runId, turn, result };
    this.records.push(record);
    if (this.firstRunId === undefined) {
      this.firstRunId = runId;
      this.resolveFirstRun(runId);
    }
    this.own(
      result.then(
        async (value) => {
          record.settled = { ok: true, value };
          await this.checkBudget();
          this.refresh(this.runtime?.snapshot());
        },
        (error: unknown) => {
          record.settled = { ok: false, error };
          if (this.failure === undefined && !(error instanceof RunCancelledError)) {
            this.failure = error instanceof Error ? error : new Error(String(error));
          }
          this.refresh();
        },
      ),
    );
  }

  /** 宿主为第一轮提供的输入身份；普通请求没有额外身份。 */
  inputIdentity(): string | undefined {
    return this.plan.inputId;
  }

  /** @internal 真实主 Run 的身份，在 Run 启动时捕获。 */
  beginMainRun(runId: string, turn: number, result: Promise<RunResult>): void {
    this.observeMainRun(runId, turn, result);
  }

  /** 本请求的真实 Run，每个都保留自己的身份与结果。 */
  async mainRuns(): Promise<readonly DelegationRequestRun[]> {
    await Promise.allSettled(this.records.map((record) => record.result));
    return this.records.flatMap((record) =>
      record.settled === undefined
        ? []
        : record.settled.ok
          ? [
              {
                runId: record.runId,
                sessionId: this.host.options.sessionId,
                turn: record.turn,
                result: record.settled.value,
              },
            ]
          : [],
    );
  }

  /** 停止请求：主 Run、全部子任务及其后代。 */
  async cancel(reason: string): Promise<boolean> {
    this.cancelling ??= reason;
    this.stop.abort(reason);
    const runtime = this.runtime;
    if (runtime === undefined) {
      const error = new RunCancelledError(reason);
      this.rejectFirstRun(error);
      this.rejectResult(error);
      return true;
    }
    this.cancellingPromise ??= runtime.cancel(`cancel-${this.requestId}-${this.cancelCommands++}`).then(
      () => true,
      (error: unknown) => {
        const failure = this.background.recordFailure(error);
        this.failure ??= failure;
        return false;
      },
    );
    return this.cancellingPromise;
  }

  /** 账本阻塞时给出准确原因，并在下一次主会话调用前停止请求。 */
  private async checkBudget(): Promise<void> {
    const ledger = this.ledger;
    if (ledger === undefined) return;
    const snapshot = await ledger.snapshot();
    this.report.update(snapshot);
    const totals = sharedBudgetTotals(snapshot);
    this.totals = totals;
    // usage 完整性直接来自账本：没有上报 usage 的调用与按预留值计账的估计值都使它为 false。
    this.usageComplete = totals.usageComplete;
    if (!totals.blocked || this.cancelling !== undefined) return;
    const configuration = this.host.options.configuration;
    this.budgetReason ??=
      configuration.maxModelCalls !== null && totals.modelCalls > configuration.maxModelCalls
        ? `Request model call budget exhausted: ${totals.modelCalls}/${configuration.maxModelCalls}`
        : configuration.maxTotalTokens !== undefined && totals.totalTokens > configuration.maxTotalTokens
          ? `Request token budget exhausted: ${totals.totalTokens}/${configuration.maxTotalTokens} tokens`
          : configuration.maxCostUsd !== undefined && totals.costUsd > configuration.maxCostUsd
            ? `Request cost budget exhausted: ${totals.costUsd}/${configuration.maxCostUsd} USD`
            : snapshot.calls.some((call) => call.exceededReservation)
              ? "A request exceeded its per-call budget reservation"
              : "Request model usage or cost is unknown; the request stops before the next model call";
    this.failure ??= new Error(this.budgetReason);
  }

  start(): Promise<void> {
    const run = this.startOwned();
    this.startup = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async startOwned(): Promise<void> {
    const host = this.host;
    const options = host.options;
    const configuration = options.configuration;
    const checkNotCancelled = () => {
      if (this.cancelling !== undefined) {
        throw new RunCancelledError(this.cancelling);
      }
    };
    checkNotCancelled();
    let runtime: CoordinationRuntime | undefined;
    let handedOffToSettle = false;
    try {
      this.ledger = await SubagentRequestLedger.open(
        host.directory(this.requestId),
        this.requestId,
        omitUndefined({
          maxModelCalls: configuration.maxModelCalls,
          maxTotalTokens: configuration.maxTotalTokens,
          maxCostUsd: configuration.maxCostUsd,
          tokenPrices: configuration.tokenPrices,
          reservationCostUsd: configuration.reservationCostUsd,
          reserveMainCostUsd: configuration.reserveMainCostUsd,
          reservationTokens: configuration.reservationTokens,
          reserveMainCalls: configuration.reserveMainCalls,
          reserveMainTokens: configuration.reserveMainTokens,
        }),
      );
      checkNotCancelled();
      const admission = new DelegationAdmission(
        this.ledger,
        configuration,
        this.report,
        () => this.runtime?.snapshot().tasks ?? [],
      );
      admissions.set(this.ledger, admission);
      await this.checkBudget();
      checkNotCancelled();
      runtime = await CoordinationRuntime.create({
        id: this.requestId,
        store: this.host.coordinationStore(this.requestId),
        agents: host.agents(this.mode),
        policy: { ...host.policy(), checkDispatch: (task) => admission.checkDispatch(task) },
        limits: host.limits(),
        tasks: [
          {
            id: MAIN_TASK_ID,
            agent: MAIN_AGENT,
            input: bounded(this.plan.record, configuration.limits.maxInputBytes),
          },
        ],
        sessionIds: { [MAIN_TASK_ID]: options.sessionId },
      });
      checkNotCancelled();
      this.state = this.project(runtime.snapshot());
      host.emit({ type: "delegation.started", state: this.state });
      await this.save();
      checkNotCancelled();
      this.runtime = runtime;
      this.relay = this.relayEvents(runtime);
      this.own(this.relay);
      this.settled = this.settle(runtime);
      this.settlement = Promise.allSettled([this.settled]);
      handedOffToSettle = true;
      this.own(runtime.start());
      await this.firstRun;
    } catch (error) {
      if (!handedOffToSettle) {
        let cleanupError: unknown;
        if (runtime !== undefined) {
          this.runtime = undefined;
          try {
            await runtime.close();
          } catch (closeError) {
            cleanupError ??= closeError;
          }
        }
        if (this.ledger !== undefined) {
          const ledger = this.ledger;
          this.ledger = undefined;
          try {
            await ledger.close();
          } catch (ledgerError) {
            cleanupError ??= ledgerError;
          }
        }
        const failureError = asError(error);
        this.rejectFirstRun(failureError);
        this.rejectResult(failureError);
        if (cleanupError !== undefined && error instanceof RunCancelledError) {
          throw cleanupError;
        }
      }
      throw error;
    }
  }

  async waitForSettlement(): Promise<void> {
    await this.startup;
    const results = await this.settlement;
    const failed = results?.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }

  private async settle(runtime: CoordinationRuntime): Promise<void> {
    let outcome: RunResult | Error;
    try {
      const snapshot = await runtime.wait();
      // 结束时重新读取账本，报告真实的调用次数、usage 完整性与阻塞状态。
      await this.checkBudget();
      this.state = this.project(snapshot);
      const main = snapshot.tasks.find((task) => task.id === MAIN_TASK_ID);
      outcome =
        main?.status === "completed" && this.state.status !== "recovery-required"
          ? this.resultOf(main)
          : failure(main, this.failure, this.cancelling, snapshot);
    } catch (error) {
      outcome = asError(error);
    }
    if (this.state !== undefined) this.host.emit({ type: "delegation.finished", state: structuredClone(this.state) });
    try {
      await this.closeRuntime(runtime);
    } catch (error) {
      // 资源释放失败必须让调用者看到，不能以成功结果掩盖。
      const failure = asError(error);
      this.failure ??= failure;
      outcome = failure;
    }
    // 先释放宿主再结束请求结果，保证新的用户输入不会遇到活动请求。
    try {
      await this.save();
    } catch (error) {
      outcome = asError(error);
    } finally {
      try {
        await this.host.release(this);
      } catch (error) {
        outcome = asError(error);
      }
    }
    if (outcome instanceof Error) {
      if (this.records.length === 0) this.rejectFirstRun(outcome);
      this.rejectResult(outcome);
    } else {
      this.resolveResult(outcome);
    }
    await this.outcomes;
  }

  private resultOf(main: CoordinationTask): RunResult | Error {
    const runId = main.output?.runId;
    const record =
      runId === undefined ? this.records.at(-1) : [...this.records].reverse().find((entry) => entry.runId === runId);
    if (record?.settled?.ok !== true) {
      return new Error("The main request Run finished without a durable result");
    }
    return record.settled.value;
  }

  private async closeRuntime(runtime: CoordinationRuntime): Promise<void> {
    this.ended = true;
    try {
      await runtime.close();
    } finally {
      try {
        await this.background.idle();
        await this.cancellingPromise;
        await this.relay;
      } finally {
        await this.ledger?.close();
      }
    }
    this.background.throwIfFailed();
  }

  private own(operation: Promise<unknown>): void {
    this.background.track(
      operation.catch((error: unknown) => {
        const failure = this.background.recordFailure(error);
        this.failure ??= failure;
      }),
    );
  }

  private async relayEvents(runtime: CoordinationRuntime): Promise<void> {
    for await (const event of runtime.events) {
      if (event.type === "state.changed") {
        admissionFor(this.ledger).observe(event.snapshot.tasks);
        this.refresh(event.snapshot);
      } else if (event.type === "agent.event") {
        this.relayAgentEvent(event.taskId, event.sessionId, event.event);
      } else {
        this.failure ??= new Error(event.message);
      }
    }
  }

  private relayAgentEvent(taskId: string, sessionId: string, event: AgentApplicationEvent): void {
    const host = this.host;
    const task = this.state?.tasks.find((entry) => entry.id === taskId);
    host.emit({
      type: "delegation.event",
      taskId,
      role: task?.role ?? taskId,
      depth: task?.depth ?? 1,
      sessionId,
      event,
    });
    if (event.type === "permission.event") {
      if (event.event.type === "approval.requested") host.trackApproval(event.event.request.id, taskId);
      else if (event.event.type === "approval.resolved" || event.event.type === "approval.cancelled") {
        host.forgetApproval(event.event.requestId);
      }
    }
  }

  private refresh(snapshot?: CoordinationSnapshot): void {
    if (snapshot !== undefined) this.state = this.project(snapshot);
    if (this.state !== undefined) {
      this.host.emit({ type: "delegation.updated", state: structuredClone(this.state) });
    }
  }

  private project(snapshot: CoordinationSnapshot): DelegationState {
    const configuration = this.host.options.configuration;
    const changedFiles = this.changedFiles();
    return {
      requestId: this.requestId,
      status: statusOf(snapshot.tasks, this.cancelling, this.budgetReason, !!configuration.scheduling),
      mainRunIds: this.records.map((record) => record.runId),
      startedAt: this.startedAt,
      updatedAt: Date.now(),
      tasks: snapshot.tasks.map((task) => this.report.project(this.host.projectTask(task, snapshot, changedFiles))),
      budget: omitUndefined({
        modelCalls: this.totals.modelCalls,
        totalTokens: this.totals.totalTokens,
        maxModelCalls: configuration.maxModelCalls,
        maxTotalTokens: configuration.maxTotalTokens,
        maxCostUsd: configuration.maxCostUsd,
        costUsd: this.totals.costComplete ? this.totals.costUsd : undefined,
        costComplete: this.totals.costComplete,
        usageComplete: this.usageComplete,
      }),
    };
  }

  private async save(): Promise<void> {
    const host = this.host;
    if (this.state === undefined) return;
    const record: DelegationRequest = {
      requestId: this.requestId,
      status: this.state.status,
      startedAt: this.startedAt,
      ...(this.ended ? { finishedAt: this.state.updatedAt } : {}),
      mainRunIds: this.state.mainRunIds,
      tasks: this.state.tasks,
      ...omitUndefined({ budget: this.state.budget }),
    };
    host.requests = [record, ...host.requests.filter((request) => request.requestId !== this.requestId)].slice(
      0,
      MAX_INDEXED_REQUESTS,
    );
    await host.options.saveRequests(host.requests);
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

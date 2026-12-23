import { randomUUID } from "node:crypto";
import {
  AsyncEventQueue,
  AsyncStateSerializer,
  omitUndefined,
  validateTelemetryCorrelation,
  type TelemetryCorrelation,
  type Tracer,
} from "@sortedyuan/may/core";
import type { ApprovalDecision } from "@sortedyuan/may/permissions";
import type {
  CoordinationAgent,
  CoordinationEvent,
  CoordinationJournal,
  CoordinationLimits,
  CoordinationPolicy,
  CoordinationSnapshot,
  CoordinationStore,
  CoordinationTask,
  TaskGraphChange,
  TaskRecovery,
  TaskSpec,
} from "./types.js";
import { copy, freeze, limits, name, validateGraph } from "./validation.js";
import { validateSnapshot } from "./snapshot-validation.js";
import {
  cancelTasks,
  deadlineExceeded,
  deadlineRemaining,
  recoveredTask,
  replaceTask,
  taskById,
  taskExecution,
  taskSpecOf,
} from "./runtime-state.js";
import { RuntimeTaskCommands } from "./runtime-commands.js";
import type { RuntimeCommandHost } from "./runtime-command-host.js";
import { RuntimeHostCommands } from "./runtime-host-commands.js";
import { coordinationErrorMessage as message, RuntimeDispatcher, type ActiveTask } from "./runtime-dispatcher.js";
import { captureOptions, snapshotAgent, snapshotPolicy } from "./runtime-configuration.js";

/** @experimental */
export interface CoordinationRuntimeOptions {
  readonly tracer?: Tracer;
  readonly telemetry?: TelemetryCorrelation;
  readonly id: string;
  readonly store: CoordinationStore;
  readonly agents: Readonly<Record<string, CoordinationAgent>>;
  readonly policy: CoordinationPolicy;
}

/** @experimental */
export interface CreateCoordinationOptions extends CoordinationRuntimeOptions {
  readonly tasks: readonly TaskSpec[];
  readonly limits?: Partial<CoordinationLimits>;
  /**
   * 初始任务的 Session 身份，用于根任务在宿主已经打开的 Session 中运行的情况。
   * 没有给出的任务获得新的身份。
   */
  readonly sessionIds?: Readonly<Record<string, string>>;
}

/** Task graphs and bounded delegation on one host. Opening never executes agents.
 * @experimental
 */
export class CoordinationRuntime {
  readonly events: AsyncIterable<CoordinationEvent>;
  private readonly serial = new AsyncStateSerializer();
  private readonly queue = new AsyncEventQueue<CoordinationEvent>({
    maxBufferedValues: 1024,
    isDroppable: () => true, // Durable state/history remain available through inspection.
  });
  private readonly active = new Map<string, ActiveTask>();
  private readonly cancellationDeliveries = new Set<string>();
  private readonly waiters = new Set<{
    resolve: (snapshot: CoordinationSnapshot) => void;
    reject: (error: Error) => void;
  }>();
  private readonly agents: ReadonlyMap<string, CoordinationAgent>;
  private readonly policy: CoordinationPolicy;
  private readonly hostCommands: RuntimeHostCommands;
  private readonly dispatcher: RuntimeDispatcher;
  private readonly tracer: Tracer | undefined;
  private readonly telemetry: TelemetryCorrelation | undefined;
  private state: CoordinationSnapshot;
  private started = false;
  private closing = false;
  private closePromise: Promise<void> | undefined;
  private fatal: Error | undefined;
  private deadline: ReturnType<typeof setTimeout> | undefined;

  private constructor(
    options: CoordinationRuntimeOptions,
    private readonly journal: CoordinationJournal,
    state: CoordinationSnapshot,
  ) {
    this.tracer = options.tracer;
    this.telemetry = options.telemetry === undefined ? undefined : validateTelemetryCorrelation(options.telemetry);
    this.state = freeze(copy(state));
    this.agents = new Map(Object.entries(options.agents).map(([key, agent]) => [key, snapshotAgent(agent)]));
    this.policy = snapshotPolicy(options.policy);
    const runtime = this;
    const commandAccess: RuntimeCommandHost = {
      serial: this.serial,
      agents: this.agents,
      policy: this.policy,
      active: this.active,
      get state() {
        return runtime.state;
      },
      get closing() {
        return runtime.closing;
      },
      assertOpen: () => this.assertOpen(),
      save: (next) => this.save(next),
      execution: (task) => this.execution(task),
      pump: () => this.pump(),
      fail: (error) => this.fail(error),
    };
    this.hostCommands = new RuntimeHostCommands({
      ...commandAccess,
      get state() {
        return runtime.state;
      },
      get started() {
        return runtime.started;
      },
      recover: (task) => this.recover(task),
      abortCancelled: () => this.abortCancelled(),
      cancelDetachedExecutions: (force) => this.cancelDetachedExecutions(force),
    });
    this.dispatcher = new RuntimeDispatcher({
      serial: this.serial,
      active: this.active,
      policy: this.policy,
      tracer: this.tracer,
      telemetry: this.telemetry,
      commands: new RuntimeTaskCommands(commandAccess),
      get state() {
        return runtime.state;
      },
      get started() {
        return runtime.started;
      },
      get closing() {
        return runtime.closing;
      },
      get fatal() {
        return runtime.fatal;
      },
      emit: (event) => this.queue.push(event),
      requireAgent: (name) => this.requireAgent(name),
      save: (next) => this.save(next),
      stopAll: (reason) => this.stopAll(reason),
      scheduleDeadline: () => this.scheduleDeadline(),
      notifyIdle: () => this.notifyIdle(),
      abortCancelled: () => this.abortCancelled(),
      cancelDetachedExecutions: () => this.cancelDetachedExecutions(),
      recover: (task) => this.recover(task),
      applyRecovery: (taskId, result, allowNotStarted) => this.applyRecovery(taskId, result, allowNotStarted),
      fail: (error) => this.fail(error),
    });
    this.events = this.queue;
  }

  static async create(options: CreateCoordinationOptions): Promise<CoordinationRuntime> {
    options = captureOptions(options);
    name(options.id, "coordination id");
    name(options.policy.version, "policy version");
    const budget = limits(options.limits);
    const tasks = copy(options.tasks);
    validateGraph(tasks, budget.maxTasks, budget.maxInputBytes);
    const state: CoordinationSnapshot = {
      format: 1,
      id: options.id,
      revision: 1,
      policyVersion: options.policy.version,
      limits: budget,
      tasks: tasks.map((task) => {
        const agent = options.agents[task.agent];
        if (!Object.hasOwn(options.agents, task.agent) || !agent) throw new Error(`Unknown agent: ${task.agent}`);
        name(agent.version, "agent version");
        return {
          ...taskSpecOf(task),
          agentVersion: agent.version,
          dispatchId: randomUUID(),
          sessionId: sessionId(options, task),
          turn: 0,
          status: "queued",
        };
      }),
      commands: {},
    };
    const journal = await options.store.acquire(options.id);
    try {
      if ((await journal.read()) !== undefined) throw new Error("Coordination already exists; use resume");
      const runtime = new CoordinationRuntime(options, journal, state);
      for (const task of runtime.state.tasks) {
        if ((await runtime.policy.authorize(task, state.id)) !== true)
          throw new Error(`Task authorization denied: ${task.id}`);
      }
      await journal.commit(state, 0);
      return runtime;
    } catch (error) {
      await journal.close();
      throw error;
    }
  }

  static async resume(options: CoordinationRuntimeOptions): Promise<CoordinationRuntime> {
    options = captureOptions(options);
    const journal = await options.store.acquire(options.id);
    try {
      const state = await journal.read();
      if (state === undefined) throw new Error("Coordination does not exist");
      validateSnapshot(state, options.id);
      if (state.policyVersion !== options.policy.version) throw new Error("Coordination policy version changed");
      for (const task of [
        ...state.tasks,
        ...(state.graphChanges ?? []).flatMap((revision) => revision.previous),
        ...state.tasks.flatMap((task) => (task.attempts ?? []).map((attempt) => attempt.task)),
      ]) {
        for (const owner of [
          task,
          ...(task.pendingHandoff ? [task.pendingHandoff] : []),
          ...(task.handoffs ?? []).flatMap(({ from, to }) => [from, to]),
        ]) {
          if (
            !Object.hasOwn(options.agents, owner.agent) ||
            options.agents[owner.agent]?.version !== owner.agentVersion
          ) {
            throw new Error(`Agent missing or version changed: ${owner.agent}`);
          }
        }
      }
      const runtime = new CoordinationRuntime(options, journal, state);
      // Read-only reconciliation of dispatched tasks. Never execute or re-submit inputs here.
      for (const task of state.tasks) {
        if (!["running", "cancelling", "recovery-required"].includes(task.status)) continue;
        await runtime.applyRecovery(task.id, await runtime.recover(task), true);
      }
      return runtime;
    } catch (error) {
      await journal.close();
      throw error;
    }
  }

  snapshot(): CoordinationSnapshot {
    return freeze(copy(this.state));
  }

  start(): Promise<void> {
    return this.serial.run(async () => {
      this.assertOpen();
      if (this.state.startedAt === undefined) await this.save({ ...this.state, startedAt: Date.now() });
      this.started = true;
      this.scheduleDeadline();
      await this.pump();
    });
  }

  /** Resolves at quiescence, including recovery-blocked graphs; inspect task statuses. */
  async wait(): Promise<CoordinationSnapshot> {
    await this.start();
    return new Promise((resolve, reject) => {
      // Observe quiescence only between complete scheduler transitions, not while
      // a finished task has released its slot and its dependant is being persisted.
      void this.serial
        .run(() => {
          this.assertOpen();
          if (this.active.size === 0 && !this.dispatcher.awaitingBatch) resolve(this.snapshot());
          else this.waiters.add({ resolve, reject });
        })
        .catch(reject);
    });
  }

  /** Cancels one task, or the entire graph when taskId is omitted. */
  cancel(commandId: string, taskId?: string): Promise<void> {
    return this.hostCommands.cancel(commandId, taskId);
  }

  /** Host reconciliation records a verified terminal outcome, never retries work. */
  resolveRecovery(
    commandId: string,
    taskId: string,
    finding: string,
    outcome: Extract<TaskRecovery, { status: "completed" | "failed" | "cancelled" }>,
  ): Promise<void> {
    return this.hostCommands.resolveRecovery(commandId, taskId, finding, outcome);
  }

  async resolveApproval(taskId: string, requestId: string, decision: ApprovalDecision): Promise<boolean> {
    return this.hostCommands.resolveApproval(taskId, requestId, decision);
  }

  /** Explicitly authorizes a new attempt; does not retry any uncertain execution. */
  retryTask(commandId: string, taskId: string, finding: string): Promise<void> {
    return this.hostCommands.retryTask(commandId, taskId, finding);
  }

  /** Atomic host-only graph editing. Submitted nodes and their identities are immutable. */
  rewriteGraph(commandId: string, requested: TaskGraphChange): Promise<void> {
    return this.hostCommands.rewriteGraph(commandId, requested);
  }

  /** Stops scheduling, cancels active executions, then releases journal ownership. */
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.dispatcher.clearBatchTimer();
    this.closePromise = (async () => {
      if (this.deadline !== undefined) clearTimeout(this.deadline);
      await this.serial
        .run(async () => {
          this.started = false;
          if (!this.fatal) {
            const tasks = this.state.tasks.map((task) =>
              this.active.has(task.id) ||
              (this.requireAgent(task.agent).cancel !== undefined &&
                ["running", "cancelling", "recovery-required"].includes(task.status))
                ? {
                    ...task,
                    status:
                      task.status === "recovery-required" ? ("recovery-required" as const) : ("cancelling" as const),
                    cancelRequested: true,
                    detail: "Runtime closed",
                  }
                : task,
            );
            if (tasks.some((task, index) => task !== this.state.tasks[index]))
              await this.save({ ...this.state, tasks });
            await this.cancelDetachedExecutions(true);
          }
        })
        .catch((error) => this.fail(error));
      for (const active of this.active.values()) active.controller.abort("Runtime closed");
      await Promise.all([...this.active.values()].map((active) => active.done));
      if (!this.fatal) await this.serial.run(() => this.cancelDetachedExecutions()).catch((error) => this.fail(error));
      await this.serial.close();
      await this.journal.close();
      this.notifyIdle();
      this.queue.close();
    })();
    return this.closePromise;
  }

  private pump(): Promise<void> {
    return this.dispatcher.pump();
  }

  private execution(task: CoordinationTask) {
    return taskExecution(this.state, task, this.telemetry);
  }

  private async recover(task: CoordinationTask): Promise<TaskRecovery> {
    try {
      return await this.requireAgent(task.agent).recover(this.execution(task));
    } catch (error) {
      return { status: "recovery-required", detail: `Cannot establish durable outcome: ${message(error)}` };
    }
  }

  private async applyRecovery(taskId: string, outcome: TaskRecovery, allowNotStarted: boolean): Promise<void> {
    const task = this.task(taskId);
    let next: CoordinationTask;
    try {
      next = recoveredTask(this.state, task, outcome, allowNotStarted);
    } catch (error) {
      next = { ...task, status: "recovery-required", detail: message(error) };
    }
    await this.save(this.replace(next));
  }

  private async stopAll(reason: string): Promise<void> {
    if (this.fatal || this.closing || this.state.stopReason) return;
    this.dispatcher.clearBatchTimer();
    await this.save(this.cancelState(undefined, reason));
    this.abortCancelled();
    await this.cancelDetachedExecutions();
    this.notifyIdle();
  }

  private cancelState(taskId: string | undefined, reason: string): CoordinationSnapshot {
    return cancelTasks(this.state, taskId, reason);
  }

  private abortCancelled(): void {
    for (const [id, active] of this.active)
      if (this.task(id).cancelRequested) active.controller.abort(this.task(id).detail);
  }

  /** A persisted intent may outlive its local execute promise after a transport failure. */
  private async cancelDetachedExecutions(force = false): Promise<void> {
    for (const previous of this.state.tasks) {
      const task = this.task(previous.id),
        agent = this.requireAgent(task.agent);
      if (
        !task.cancelRequested ||
        this.active.has(task.id) ||
        !agent.cancel ||
        ["completed", "failed"].includes(task.status)
      )
        continue;
      // Pristine queued nodes were never dispatched. No remote cancellation is needed.
      if (task.status === "cancelled" && task.inbox === undefined) continue;
      const identity = `${task.dispatchId}:${task.turn ?? 0}`;
      if (!force && this.cancellationDeliveries.has(identity)) continue;
      this.cancellationDeliveries.add(identity);
      try {
        await agent.cancel(this.execution(task));
      } catch (error) {
        // A failed control delivery cannot prove that an externally owned job stopped.
        await this.save(
          this.replace({
            ...task,
            status: "recovery-required",
            detail: `Cancellation delivery is unconfirmed: ${message(error)}`,
          }),
        );
      }
    }
  }

  private task(id: string): CoordinationTask {
    return taskById(this.state, id);
  }

  private replace(task: CoordinationTask): CoordinationSnapshot {
    return replaceTask(this.state, task);
  }

  private async save(state: CoordinationSnapshot): Promise<void> {
    if (this.fatal) throw this.fatal;
    const next = freeze(copy({ ...state, revision: this.state.revision + 1 }));
    try {
      await this.journal.commit(next, this.state.revision);
    } catch (error) {
      this.fail(error);
      throw error;
    }
    this.state = next;
    this.queue.push({ type: "state.changed", snapshot: this.snapshot() });
  }

  private fail(error: unknown): void {
    if (this.fatal) return;
    this.fatal = error instanceof Error ? error : new Error(String(error));
    this.dispatcher.clearBatchTimer();
    if (this.deadline !== undefined) clearTimeout(this.deadline);
    for (const active of this.active.values()) active.controller.abort("Coordination persistence/control failure");
    this.queue.push({ type: "runtime.failed", message: this.fatal.message });
    for (const waiter of this.waiters) waiter.reject(this.fatal);
    this.waiters.clear();
  }

  private notifyIdle(): void {
    if (this.active.size !== 0 || this.dispatcher.awaitingBatch) return;
    for (const waiter of this.waiters) this.fatal ? waiter.reject(this.fatal) : waiter.resolve(this.snapshot());
    this.waiters.clear();
    if (
      this.deadline !== undefined &&
      this.state.tasks.every((task) => ["completed", "failed", "cancelled"].includes(task.status))
    ) {
      clearTimeout(this.deadline);
      this.deadline = undefined;
    }
  }

  private assertOpen(): void {
    if (this.fatal) throw this.fatal;
    if (this.closing) throw new Error("Coordination runtime is closed");
  }

  private requireAgent(name: string): CoordinationAgent {
    const agent = this.agents.get(name);
    if (agent === undefined) throw new Error(`Unknown agent: ${name}`);
    return agent;
  }

  private scheduleDeadline(): void {
    if (this.deadline !== undefined || this.state.stopReason !== undefined) return;
    const remaining = deadlineRemaining(this.state);
    if (remaining === undefined || remaining <= 0) return;
    this.deadline = setTimeout(() => {
      void this.serial.run(() => this.stopAll("Coordination deadline exceeded")).catch((error) => this.fail(error));
    }, remaining);
  }
}

function sessionId(options: CreateCoordinationOptions, task: TaskSpec): string {
  const declared = options.sessionIds?.[task.id];
  if (declared === undefined) return randomUUID();
  name(declared, `session id of task ${task.id}`);
  return declared;
}

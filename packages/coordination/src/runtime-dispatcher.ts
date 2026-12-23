import {
  correlationTraceAttributes,
  endTraceSpan,
  omitUndefined,
  startTraceSpan,
  type AsyncStateSerializer,
  type TelemetryCorrelation,
  type Tracer,
} from "@sortedyuan/may/core";
import type { RuntimeTaskCommands } from "./runtime-commands.js";
import { advanceWait } from "./runtime-child-waits.js";
import {
  cancelTasks,
  deadlineExceeded,
  latestHandoff,
  pendingMessages,
  replaceTask,
  taskById,
  taskExecution,
  taskSpec,
} from "./runtime-state.js";
import type {
  CoordinationAgent,
  CoordinationEvent,
  CoordinationPolicy,
  CoordinationSnapshot,
  CoordinationTask,
  TaskOutput,
  TaskRecovery,
} from "./types.js";
import { copy, freeze, validateOutput } from "./validation.js";

export interface ActiveTask {
  readonly controller: AbortController;
  readonly done: Promise<void>;
}

interface DispatchHost {
  readonly state: CoordinationSnapshot;
  readonly serial: AsyncStateSerializer;
  readonly active: Map<string, ActiveTask>;
  readonly started: boolean;
  readonly closing: boolean;
  readonly fatal: Error | undefined;
  readonly policy: CoordinationPolicy;
  readonly tracer: Tracer | undefined;
  readonly telemetry: TelemetryCorrelation | undefined;
  readonly commands: RuntimeTaskCommands;
  save(state: CoordinationSnapshot): Promise<void>;
  emit(event: CoordinationEvent): void;
  requireAgent(name: string): CoordinationAgent;
  stopAll(reason: string): Promise<void>;
  scheduleDeadline(): void;
  notifyIdle(): void;
  abortCancelled(): void;
  cancelDetachedExecutions(): Promise<void>;
  fail(error: unknown): void;
  recover(task: CoordinationTask): Promise<TaskRecovery>;
  applyRecovery(taskId: string, result: TaskRecovery, allowNotStarted: boolean): Promise<void>;
}

export class RuntimeDispatcher {
  private batchTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly host: DispatchHost) {}

  get awaitingBatch(): boolean {
    return this.batchTimer !== undefined;
  }

  clearBatchTimer(): void {
    if (this.batchTimer !== undefined) clearTimeout(this.batchTimer);
    this.batchTimer = undefined;
  }

  private scheduleBatch(deadline: number | undefined): void {
    this.clearBatchTimer();
    const host = this.host;
    if (deadline === undefined || host.closing || host.fatal || host.state.stopReason) return;
    this.batchTimer = setTimeout(
      () => {
        void host.serial.run(() => this.pump()).catch((error: unknown) => host.fail(error));
      },
      Math.max(0, Math.min(60_000, deadline - Date.now())),
    );
  }

  async pump(): Promise<void> {
    const host = this.host;
    if (!host.started || host.closing || host.fatal) {
      host.notifyIdle();
      return;
    }
    await host.cancelDetachedExecutions();
    if (!host.state.stopReason && deadlineExceeded(host.state)) {
      await host.stopAll("Coordination deadline exceeded");
      return;
    }
    host.scheduleDeadline();

    let changed = true;
    while (changed) {
      changed = false;
      for (const task of host.state.tasks) {
        if (
          task.parentTaskId !== undefined &&
          (task.backgroundFromTurn === undefined
            ? ["completed", "failed", "cancelled"]
            : ["failed", "cancelled"]
          ).includes(taskById(host.state, task.parentTaskId).status) &&
          !["completed", "failed", "cancelled"].includes(task.status) &&
          !task.cancelRequested
        ) {
          await host.save(cancelTasks(host.state, task.id, "Parent task is terminal"));
          host.abortCancelled();
          await host.cancelDetachedExecutions();
          changed = true;
          continue;
        }
        if (
          task.status === "queued" &&
          task.dependsOn.some((id) => ["failed", "cancelled"].includes(taskById(host.state, id).status))
        ) {
          await host.save(
            replaceTask(host.state, { ...task, status: "failed", detail: "Dependency did not complete successfully" }),
          );
          changed = true;
        }
      }
    }

    let nextBatch: number | undefined;
    for (const task of host.state.tasks) {
      if (task.status !== "waiting") continue;
      const next = advanceWait(host.state, task, host.policy.canSendToWaitingTask);
      if (next !== task) await host.save(replaceTask(host.state, next));
      if (next.status === "failed") {
        await this.pump();
        return;
      }
      if (next.status === "waiting" && next.batchDeadline !== undefined)
        nextBatch = Math.min(nextBatch ?? Infinity, next.batchDeadline);
    }
    this.scheduleBatch(nextBatch);

    while (!host.state.stopReason && host.active.size < host.state.limits.maxConcurrent) {
      const task = host.state.tasks.find(
        (task) =>
          task.status === "queued" &&
          task.dependsOn.every((id) => taskById(host.state, id).status === "completed") &&
          this.parentReady(task),
      );
      if (!task) break;
      const refusal = await this.dispatchRefusal(task);
      if (host.closing) break;
      if (deadlineExceeded(host.state)) {
        await host.stopAll("Coordination deadline exceeded");
        return;
      }
      if (refusal !== undefined) {
        const limitedBy = /^(?:DELEGATION_|DELIVERY_RESERVE_|SHARED_BUDGET_)[A-Z_]+\b/u.exec(refusal)?.[0];
        await host.save(
          replaceTask(host.state, { ...task, status: "failed", detail: refusal, ...omitUndefined({ limitedBy }) }),
        );
        await this.pump();
        return;
      }
      const inbox = task.inbox ?? pendingMessages(host.state, task.id).map((message) => message.id);
      const { recoveryVersion: _previousRecoveryVersion, ...pending } = task;
      const recoveryVersion = host.requireAgent(task.agent).recoveryVersion;
      const running = { ...pending, inbox, status: "running" as const, ...omitUndefined({ recoveryVersion }) };
      await host.save({
        ...replaceTask(host.state, running),
        messages: (host.state.messages ?? []).map((message) =>
          inbox.includes(message.id) ? { ...message, deliveredTurn: task.turn ?? 0 } : message,
        ),
      });
      this.launch(running);
    }
    host.notifyIdle();
  }

  private parentReady(task: CoordinationTask): boolean {
    if (task.parentTaskId === undefined) return true;
    const parent = taskById(this.host.state, task.parentTaskId);
    if (parent.status === "waiting") return true;
    if (parent.status === "running") return !parent.waitFor?.includes(task.id);
    return task.backgroundFromTurn !== undefined && parent.status === "completed";
  }

  private async dispatchRefusal(task: CoordinationTask): Promise<string | undefined> {
    const { policy, state } = this.host;
    try {
      let allowed = (await policy.authorize(freeze(copy(task)), state.id)) === true;
      if (task.parentTaskId !== undefined)
        allowed &&= (await policy.authorizeDelegation?.(taskById(state, task.parentTaskId), task, state.id)) === true;
      const handoff = latestHandoff(task);
      if (handoff)
        allowed &&= (await policy.authorizeHandoff?.(handoff.from, taskSpec(task), handoff.input, state.id)) === true;
      const retry = task.attempts?.at(-1);
      if (retry) allowed &&= (await policy.authorizeRetry?.(retry.task, retry.finding, state.id)) === true;
      const stage = task.continuations?.at(-1);
      if (stage && stage.turn === task.turn && task.parentTaskId !== undefined) {
        const { continuations, ...current } = task;
        const source: CoordinationTask = freeze({
          ...current,
          status: "completed",
          turn: stage.turn - 1,
          output: stage.output,
          ...(continuations && continuations.length > 1 ? { continuations: continuations.slice(0, -1) } : {}),
        });
        allowed &&=
          (await policy.authorizeContinuation?.(taskById(state, task.parentTaskId), source, stage.input, state.id)) ===
          true;
      }
      if (!allowed) return "Task authorization denied";
      const reason = await policy.checkDispatch?.(task, state.id);
      if (reason === undefined) return undefined;
      return typeof reason === "string" && reason.trim() ? reason.slice(0, 4096) : "Task dispatch refused";
    } catch {
      return "Task authorization denied";
    }
  }

  private launch(task: CoordinationTask): void {
    const host = this.host;
    const controller = new AbortController();
    const agent = host.requireAgent(task.agent);
    const baseExecution = taskExecution(host.state, task, host.telemetry);
    const span = startTraceSpan(host.tracer, "may.coordination.dispatch", {
      ...omitUndefined({ parent: host.telemetry?.parent }),
      attributes: { ...correlationTraceAttributes(baseExecution.telemetry), "may.task.turn": task.turn ?? 0 },
    });
    const execution = {
      ...baseExecution,
      telemetry: {
        ...baseExecution.telemetry,
        ...omitUndefined({ parent: span?.context }),
      },
    };
    const done = Promise.resolve()
      .then(async () => {
        let outcome: TaskRecovery;
        try {
          if (deadlineExceeded(host.state)) controller.abort("Coordination deadline exceeded");
          controller.signal.throwIfAborted();
          const output = await agent.execute(execution, {
            signal: controller.signal,
            ...host.commands.bind(task),
            report: (event) => {
              if (!host.fatal)
                host.emit({
                  type: "agent.event",
                  taskId: task.id,
                  sessionId: task.sessionId,
                  event: freeze(copy(event)),
                });
            },
          });
          outcome =
            "yielded" in output && output.yielded === true
              ? { status: "yielded" }
              : { status: "completed", output: validateOutput(output as TaskOutput, host.state.limits.maxOutputBytes) };
        } catch (error) {
          outcome = await host.recover(taskById(host.state, task.id));
          if (outcome.status === "not-started")
            outcome = {
              status: controller.signal.aborted ? "cancelled" : "failed",
              detail: `Execution stopped before any durable input was submitted: ${coordinationErrorMessage(error)}`,
            };
        }
        endTraceSpan(span, {
          status:
            outcome.status === "failed" || outcome.status === "recovery-required"
              ? "error"
              : outcome.status === "cancelled"
                ? "cancelled"
                : "ok",
          attributes: { "may.task.outcome": outcome.status },
        });
        await host.serial.run(async () => {
          try {
            if (!host.fatal) await host.applyRecovery(task.id, outcome, false);
          } finally {
            host.active.delete(task.id);
          }
          await this.pump();
        });
      })
      .catch((error) => {
        host.active.delete(task.id);
        host.fail(error);
        host.notifyIdle();
      });
    host.active.set(task.id, { controller, done });
  }
}

export function coordinationErrorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 4096);
}

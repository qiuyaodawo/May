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

function messageWaitReady({ state, policy }: DispatchHost, recipient: CoordinationTask): boolean {
  if (pendingMessages(state, recipient.id).length) return true;
  const eligible = policy.canSendToWaitingTask;
  if (!eligible) return false;
  if ((state.messages?.length ?? 0) >= (state.limits.maxMessages ?? 1024)) return true;
  // A peer waiting for children or with mail of its own can still reply. Peers
  // blocked on empty inboxes cannot. Recheck after each durable wake so the
  // first task released from a mutual wait can reply to the others.
  return !state.tasks.some((sender) => {
    if (sender.id === recipient.id || sender.cancelRequested) return false;
    if (sender.status === "running" || sender.status === "queued") return eligible(sender, recipient);
    return (
      sender.status === "waiting" &&
      eligible(sender, recipient) &&
      (!sender.waitForMessages || pendingMessages(state, sender.id).length > 0)
    );
  });
}

export class RuntimeDispatcher {
  constructor(private readonly host: DispatchHost) {}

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

    for (const task of host.state.tasks) {
      if (task.status !== "waiting") continue;
      const ready =
        task.waitForMessages === true
          ? messageWaitReady(host, task)
          : task.waitFor?.every((id) => ["completed", "failed", "cancelled"].includes(taskById(host.state, id).status));
      if (!ready) continue;
      if ((task.turn ?? 0) + 1 >= (host.state.limits.maxTaskTurns ?? 16)) {
        await host.save(replaceTask(host.state, { ...task, status: "failed", detail: "Task turn limit reached" }));
        await this.pump();
        return;
      }
      const { waitFor, waitForMessages: _messages, inbox: _inbox, wakeFrom: _wake, ...rest } = task;
      await host.save(
        replaceTask(host.state, {
          ...rest,
          status: "queued",
          turn: (task.turn ?? 0) + 1,
          ...omitUndefined({ wakeFrom: waitFor }),
        }),
      );
    }

    while (!host.state.stopReason && host.active.size < host.state.limits.maxConcurrent) {
      const task = host.state.tasks.find(
        (task) =>
          task.status === "queued" &&
          task.dependsOn.every((id) => taskById(host.state, id).status === "completed") &&
          (task.parentTaskId === undefined ||
            ["running", "waiting"].includes(taskById(host.state, task.parentTaskId).status) ||
            (task.backgroundFromTurn !== undefined && taskById(host.state, task.parentTaskId).status === "completed")),
      );
      if (!task) break;
      const allowed = await this.authorize(task);
      if (host.closing) break;
      if (deadlineExceeded(host.state)) {
        await host.stopAll("Coordination deadline exceeded");
        return;
      }
      if (!allowed) {
        await host.save(replaceTask(host.state, { ...task, status: "failed", detail: "Task authorization denied" }));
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

  private async authorize(task: CoordinationTask): Promise<boolean> {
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
      return allowed;
    } catch {
      return false;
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
          outcome = await host.recover(task);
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

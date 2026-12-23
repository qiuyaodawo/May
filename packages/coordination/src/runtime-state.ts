import { randomUUID } from "node:crypto";
import { omitUndefined, type TelemetryCorrelation } from "@sortedyuan/may/core";
import type {
  CoordinationSnapshot,
  CoordinationTask,
  TaskController,
  TaskExecution,
  TaskRecovery,
  TaskSpec,
} from "./types.js";
import { copy, freeze, validateOutput } from "./validation.js";

export function taskById(state: CoordinationSnapshot, id: string): CoordinationTask {
  const task = state.tasks.find((current) => current.id === id);
  if (task === undefined) throw new Error(`Unknown task: ${id}`);
  return task;
}

export function replaceTask(state: CoordinationSnapshot, task: CoordinationTask): CoordinationSnapshot {
  return { ...state, tasks: state.tasks.map((current) => (current.id === task.id ? task : current)) };
}

export function isDuplicate(state: CoordinationSnapshot, commandId: string, payload: string): boolean {
  if (!Object.hasOwn(state.commands, commandId)) return false;
  if (state.commands[commandId] !== payload) throw new Error("Command id was reused with different input");
  return true;
}

export function pendingMessages(state: CoordinationSnapshot, taskId: string) {
  return (state.messages ?? []).filter((message) => message.toTaskId === taskId && message.deliveredTurn === undefined);
}

export function deadlineRemaining(state: CoordinationSnapshot): number | undefined {
  if (state.startedAt === undefined || state.limits.maxDurationMs === undefined) return undefined;
  return state.startedAt + state.limits.maxDurationMs - Date.now();
}

export function deadlineExceeded(state: CoordinationSnapshot): boolean {
  const remaining = deadlineRemaining(state);
  return remaining !== undefined && remaining <= 0;
}

export function cancelTasks(
  state: CoordinationSnapshot,
  taskId: string | undefined,
  reason: string,
): CoordinationSnapshot {
  const selected = taskId === undefined ? undefined : taskFamily(state, taskId);
  return {
    ...state,
    ...(taskId === undefined ? { stopReason: reason } : {}),
    tasks: state.tasks.map((task) => {
      if (selected && !selected.has(task.id)) return task;
      if (["completed", "failed", "cancelled"].includes(task.status)) return task;
      return {
        ...task,
        status:
          task.status === "queued" || task.status === "waiting"
            ? "cancelled"
            : task.status === "recovery-required"
              ? "recovery-required"
              : "cancelling",
        cancelRequested: true,
        detail: reason,
      };
    }),
  };
}

function taskFamily(state: CoordinationSnapshot, taskId: string): Set<string> {
  const selected = new Set([taskId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const task of state.tasks) {
      if (task.parentTaskId !== undefined && selected.has(task.parentTaskId) && !selected.has(task.id)) {
        selected.add(task.id);
        changed = true;
      }
    }
  }
  return selected;
}

export function hasUnfinishedDescendants(
  state: CoordinationSnapshot,
  active: ReadonlyMap<string, unknown>,
  taskId: string,
): boolean {
  const family = taskFamily(state, taskId);
  return state.tasks.some(
    (task) =>
      task.id !== taskId &&
      family.has(task.id) &&
      (!["completed", "failed", "cancelled"].includes(task.status) || active.has(task.id)),
  );
}

export function taskExecution(
  state: CoordinationSnapshot,
  task: CoordinationTask,
  telemetry: TelemetryCorrelation | undefined,
): TaskExecution & { readonly telemetry: TelemetryCorrelation } {
  return freeze(
    copy({
      coordinationId: state.id,
      task,
      telemetry: {
        ...telemetry,
        version: 1 as const,
        taskId: task.id,
        coordinationId: state.id,
        dispatchId: task.dispatchId,
      },
      dependencies: task.dependsOn.flatMap((id) => {
        const { output } = taskById(state, id);
        if (output !== undefined) return [{ taskId: id, output }];
        if (task.inbox !== undefined) throw new Error(`Task dependency "${id}" has no output`);
        return [];
      }),
      messages: (state.messages ?? []).filter((message) => task.inbox?.includes(message.id)),
      ...(task.wakeFrom === undefined
        ? {}
        : {
            wakeResults: task.wakeFrom.map((id) => {
              const child = taskById(state, id);
              // Continuing a child must not change the recorded input of the parent turn that requested it.
              const stage = child.continuations?.find((entry) => entry.parentTurn === (task.turn ?? 0));
              if (stage) return { taskId: id, status: "completed" as const, output: stage.output };
              return omitUndefined({
                taskId: id,
                status: child.status,
                output: child.output,
                detail: child.detail,
                limitedBy: child.limitedBy,
              });
            }),
          }),
      ...omitUndefined({ runBudget: state.limits.runBudget }),
    }),
  );
}

export function recoveredTask(
  state: CoordinationSnapshot,
  task: CoordinationTask,
  outcome: TaskRecovery,
  allowNotStarted: boolean,
): CoordinationTask {
  if (outcome.status === "yielded") {
    if (task.cancelRequested) return { ...task, status: "cancelled" };
    if (task.pendingHandoff) return transfer(task, task.pendingHandoff);
    if (!task.waitFor?.length && !task.waitForMessages)
      throw new Error("Agent yielded without a durable wait condition");
    return { ...task, status: "waiting" };
  }
  if (outcome.status === "completed") {
    if ((task.waitFor?.length || task.waitForMessages || task.pendingHandoff) && !task.cancelRequested)
      throw new Error("Agent completed despite a pending wait/handoff; inspect the durable boundary");
    return {
      ...task,
      status: task.cancelRequested ? "cancelled" : "completed",
      output: validateOutput(outcome.output, state.limits.maxOutputBytes),
      ...(task.cancelRequested ? { detail: "Cancellation requested; execution nevertheless returned a result" } : {}),
    };
  }
  if (outcome.status === "not-started" && allowNotStarted) {
    if (
      task.waitFor?.length ||
      task.waitForMessages ||
      task.pendingHandoff ||
      task.steeringTurn === (task.turn ?? 0) ||
      state.tasks.some((child) => child.parentTaskId === task.id && child.backgroundFromTurn === (task.turn ?? 0)) ||
      state.messages?.some((message) => message.fromTaskId === task.id && message.fromTurn === (task.turn ?? 0))
    ) {
      throw new Error("Durable task commands exist but their input history is missing; do not replay the task");
    }
    return { ...task, status: task.cancelRequested ? "cancelled" : "queued" };
  }
  if (outcome.status === "failed" || outcome.status === "cancelled" || outcome.status === "recovery-required") {
    return {
      ...task,
      status: outcome.status,
      detail: outcome.detail,
      ...omitUndefined({ limitedBy: outcome.status === "failed" ? outcome.limitedBy : undefined }),
    };
  }
  throw new Error("Invalid recovery outcome");
}

function transfer(task: CoordinationTask, handoff: NonNullable<CoordinationTask["pendingHandoff"]>): CoordinationTask {
  const {
    pendingHandoff: _handoff,
    inbox: _inbox,
    wakeFrom: _wake,
    pendingChildren: _pending,
    output: _output,
    detail: _detail,
    ...rest
  } = task;
  const turn = (task.turn ?? 0) + 1;
  const to: TaskController = {
    agent: handoff.agent,
    agentVersion: handoff.agentVersion,
    sessionId: randomUUID(),
    dispatchId: randomUUID(),
    turn,
    sessionStartTurn: turn,
  };
  return {
    ...rest,
    ...to,
    status: "queued",
    handoffs: [
      ...(task.handoffs ?? []),
      { commandId: handoff.commandId, input: handoff.input, from: controller(task), to },
    ],
  };
}

export function controller(task: CoordinationTask): TaskController {
  return {
    agent: task.agent,
    agentVersion: task.agentVersion,
    sessionId: task.sessionId,
    dispatchId: task.dispatchId,
    turn: task.turn ?? 0,
    sessionStartTurn: task.sessionStartTurn ?? 0,
  };
}

export function taskSpec(task: CoordinationTask, agent = task.agent): Readonly<TaskSpec> {
  return freeze(taskSpecOf(task, agent));
}

interface TaskSpecFields {
  readonly id: string;
  readonly agent: string;
  readonly input: string;
  readonly dependsOn: readonly string[];
  readonly files?: readonly string[];
}

export function taskSpecOf(task: TaskSpec, agent = task.agent): TaskSpecFields {
  return {
    id: task.id,
    agent,
    input: task.input,
    dependsOn: [...(task.dependsOn ?? [])],
    ...(task.files === undefined ? {} : { files: [...task.files] }),
  };
}

export function handoffCount(task: CoordinationTask): number {
  return (
    (task.handoffs?.length ?? 0) +
    (task.attempts ?? []).reduce((sum, attempt) => sum + (attempt.task.handoffs?.length ?? 0), 0)
  );
}

export function latestHandoff(task: CoordinationTask) {
  return (
    task.handoffs?.at(-1) ??
    [...(task.attempts ?? [])]
      .reverse()
      .find((attempt) => attempt.task.handoffs?.length)
      ?.task.handoffs?.at(-1)
  );
}

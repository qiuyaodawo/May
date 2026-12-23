import { pendingMessages, taskById } from "./runtime-state.js";
import type { CoordinationPolicy, CoordinationSnapshot, CoordinationTask, DelegationWaitOptions } from "./types.js";
import { positive } from "./validation.js";

export const waitPolicies = ["all", "any", "first-success", "batch"] as const;

export function childWaitOptions(options: DelegationWaitOptions): DelegationWaitOptions {
  const { waitPolicy = "all", batchWindowMs } = options;
  if (!waitPolicies.includes(waitPolicy)) throw new TypeError("Invalid delegation waitPolicy");
  if (batchWindowMs !== undefined) {
    positive(batchWindowMs, "batchWindowMs");
    if (waitPolicy !== "batch" || batchWindowMs > 60_000)
      throw new RangeError("batchWindowMs requires batch and must not exceed 60000");
  }
  if (waitPolicy === "batch") return { waitPolicy, batchWindowMs: batchWindowMs ?? 5000 };
  return waitPolicy === "all" ? {} : { waitPolicy };
}

export function withChildWait(
  parent: CoordinationTask,
  ids: readonly string[],
  options: DelegationWaitOptions,
  state: CoordinationSnapshot,
): CoordinationTask {
  if (parent.pendingHandoff) throw new Error("Task has a pending handoff");
  if (parent.waitForMessages) throw new Error("Cannot combine a child wait with a message wait in one turn");
  if ((parent.turn ?? 0) + 1 >= (state.limits.maxTaskTurns ?? 16))
    throw new Error("No task turn remains to receive delegated results");
  const wait = childWaitOptions(options);
  if (parent.waitFor && (parent.waitPolicy !== wait.waitPolicy || parent.batchWindowMs !== wait.batchWindowMs)) {
    // A continuation has no policy argument. Adopt the first explicit wait in
    // the same turn even when its command arrived after the continuation.
    const onlyContinuations = parent.waitFor.every(
      (id) => taskById(state, id).continuations?.at(-1)?.parentTurn === (parent.turn ?? 0),
    );
    if (!onlyContinuations) throw new Error("Child waits in one turn must use the same policy");
  }
  if (!Array.isArray(ids) || !ids.length) throw new Error("Expected nonempty child task ids");
  const waitFor = [...(parent.waitFor ?? []), ...ids];
  if (new Set(waitFor).size !== waitFor.length) throw new Error("Duplicate child wait");
  return { ...parent, ...wait, waitFor };
}

function messageWaitReady(
  state: CoordinationSnapshot,
  recipient: CoordinationTask,
  eligible: CoordinationPolicy["canSendToWaitingTask"],
): boolean {
  if (pendingMessages(state, recipient.id).length) return true;
  if (!eligible) return false;
  if ((state.messages?.length ?? 0) >= (state.limits.maxMessages ?? 1024)) return true;
  // A peer waiting for children or with mail of its own can still reply. Recheck
  // after each durable wake so one participant can break a mutual wait.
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

/** Compute one durable transition, preserving the original batch deadline across restart. */
export function advanceWait(
  state: CoordinationSnapshot,
  task: CoordinationTask,
  canSendToWaitingTask: CoordinationPolicy["canSendToWaitingTask"],
): CoordinationTask {
  const {
    waitFor,
    waitForMessages,
    waitPolicy,
    batchDeadline,
    batchWindowMs,
    pendingChildren,
    inbox: _inbox,
    wakeFrom: _wake,
    ...rest
  } = task;
  const pending = new Set(pendingChildren);
  const ready: string[] = [];
  if (waitForMessages) {
    if (!messageWaitReady(state, task, canSendToWaitingTask)) return task;
  } else if (waitFor) {
    let success = false;
    for (const id of waitFor) {
      const child = taskById(state, id);
      if (["completed", "failed", "cancelled"].includes(child.status)) {
        ready.push(id);
        pending.delete(id);
        if (child.status === "completed" && !child.output?.partial) success = true;
      } else pending.add(id);
    }
    if (!ready.length) {
      // A verified host retry can remove the sole outcome during a batch window.
      if (batchDeadline === undefined) return task;
      const { batchDeadline: _obsolete, ...waiting } = task;
      return waiting;
    }
    if (ready.length !== waitFor.length) {
      if (!waitPolicy || waitPolicy === "all" || (waitPolicy === "first-success" && !success)) return task;
      if (waitPolicy === "batch") {
        if (batchDeadline === undefined) return { ...task, batchDeadline: Date.now() + (batchWindowMs ?? 5000) };
        if (Date.now() < batchDeadline) return task;
      }
    }
  } else return task;
  const turn = (task.turn ?? 0) + 1;
  if (turn >= (state.limits.maxTaskTurns ?? 16))
    return { ...task, status: "failed", detail: "Task turn limit reached" };
  return {
    ...rest,
    status: "queued",
    turn,
    ...(ready.length ? { wakeFrom: ready } : {}),
    ...(pending.size ? { pendingChildren: [...pending] } : {}),
  };
}

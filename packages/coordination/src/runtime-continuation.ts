import type { RuntimeCommandHost } from "./runtime-command-host.js";
import { withChildWait } from "./runtime-child-waits.js";
import { hasUnfinishedDescendants, isDuplicate, replaceTask, taskById } from "./runtime-state.js";
import type { CoordinationSnapshot, CoordinationTask } from "./types.js";
import { canonical, name, validateOutput } from "./validation.js";

function validateInstruction(input: string, maxBytes = 65_536): void {
  if (typeof input !== "string" || !input.trim() || Buffer.byteLength(input) > maxBytes)
    throw new TypeError("Continuation requires a nonempty instruction within maxInputBytes");
}

function receipt(parentId: string, parentTurn: number, childId: string, input: string) {
  return canonical({ type: "continue-child", parentId, parentTurn, childId, input });
}

/** Called within the runtime serializer. No command can change the stage during verification. */
export async function continueChild(
  host: RuntimeCommandHost,
  activeParent: () => CoordinationTask,
  commandId: string,
  childId: string,
  input: string,
): Promise<void> {
  const { state, policy } = host;
  const parent = activeParent();
  name(commandId, "command id");
  validateInstruction(input, state.limits.maxInputBytes);
  const parentTurn = parent.turn ?? 0;
  const payload = receipt(parent.id, parentTurn, childId, input);
  if (isDuplicate(state, commandId, payload)) return;
  const child = taskById(state, childId);
  if (child.parentTaskId !== parent.id) throw new Error("Task is not a direct delegated child");
  if (
    child.status !== "completed" ||
    !child.output?.partial ||
    !child.output.runId ||
    host.active.has(childId) ||
    hasUnfinishedDescendants(state, host.active, childId) ||
    child.cancelRequested ||
    child.waitFor ||
    child.waitForMessages ||
    child.pendingHandoff
  )
    throw new Error("Only an inactive child with a verified partial result can continue");
  const turn = (child.turn ?? 0) + 1;
  if (turn >= (state.limits.maxTaskTurns ?? 16)) throw new Error("No child turn remains for continuation");
  const waiting = withChildWait(parent, [childId], parent, state);
  if ((await policy.authorizeContinuation?.(parent, child, input, state.id)) !== true)
    throw new Error("Continuation authorization denied");
  const boundary = await host.agents.get(child.agent)?.recover(host.execution(child));
  if (boundary?.status !== "completed" || !boundary.output.partial || boundary.output.runId !== child.output.runId)
    throw new Error("Cannot verify partial result at the durable Session boundary");
  activeParent();
  const { inbox: _inbox, wakeFrom: _wake, detail: _detail, output, ...previous } = child;
  const continued: CoordinationTask = {
    ...previous,
    turn,
    status: "queued",
    continuations: [...(child.continuations ?? []), { commandId, parentTurn, turn, input, output }],
  };
  await host.save({
    ...replaceTask(replaceTask(state, waiting), continued),
    commands: { ...state.commands, [commandId]: payload },
  });
}

export function validateContinuations(state: CoordinationSnapshot, task: CoordinationTask): void {
  if (task.continuations === undefined) return;
  const parent = state.tasks.find((candidate) => candidate.id === task.parentTaskId);
  if (!parent || !Array.isArray(task.continuations) || !task.continuations.length)
    throw new Error("Invalid continuation owner or history");
  let previousTurn = task.attemptStartTurn ?? 0;
  let previousParent = -1;
  for (const stage of task.continuations) {
    name(stage.commandId, "continuation command id");
    validateInstruction(stage.input, state.limits.maxInputBytes);
    validateOutput(stage.output, state.limits.maxOutputBytes);
    if (
      !Number.isSafeInteger(stage.turn) ||
      stage.turn <= previousTurn ||
      stage.turn > (task.turn ?? 0) ||
      !Number.isSafeInteger(stage.parentTurn) ||
      stage.parentTurn <= previousParent ||
      stage.parentTurn > (parent.turn ?? 0) ||
      !stage.output.partial ||
      typeof stage.output.runId !== "string" ||
      !stage.output.runId ||
      state.commands[stage.commandId] !== receipt(parent.id, stage.parentTurn, task.id, stage.input)
    )
      throw new Error("Invalid continuation history or receipt");
    previousTurn = stage.turn;
    previousParent = stage.parentTurn;
  }
}

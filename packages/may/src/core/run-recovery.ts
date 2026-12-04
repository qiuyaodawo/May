import { RunBudgetExceededError, type RunBudgetMeter } from "./budget.js";
import type { Context } from "./context.js";
import { FatalToolExecutionError, RunCancelledError, RunCheckpointError } from "./errors.js";
import { serializeError, type MayEventPayload } from "./events.js";
import type { StepInputSource } from "./runtime.js";
import {
  createCancelledToolOutcome,
  createSkippedToolOutcome,
  emitToolOutcomes,
  type ToolExecutionOutcome,
} from "./tool-outcomes.js";
import type { ToolCall } from "./types.js";

export interface PendingTools {
  closed?: boolean;
  appendAttempted?: boolean;
  readonly step: number;
  readonly calls: readonly ToolCall[];
  readonly outcomes: Array<ToolExecutionOutcome | undefined>;
  readonly executions: Array<Promise<ToolExecutionOutcome> | undefined>;
}

interface RunRecovery {
  readonly runId: string;
  readonly signal: AbortSignal;
  readonly emit: (event: MayEventPayload) => void;
  readonly budget: RunBudgetMeter;
  readonly abortPending: (reason: unknown) => void;
}

export async function failRun(
  run: RunRecovery,
  context: Context,
  pendingTools: PendingTools | undefined,
  toolSettleTimeoutMs: number,
  requireReconciliation: () => void,
  error: unknown,
): Promise<never> {
  const { runId, signal, emit, budget, abortPending } = run;
  const wasAborted = signal.aborted;
  if (pendingTools !== undefined) {
    abortPending(error);
    const settled = await settleWithin(
      pendingTools.executions.filter((value) => value !== undefined),
      toolSettleTimeoutMs,
    );
    pendingTools.closed = true;
    if (!settled) {
      requireReconciliation();
      const failure = new RunCheckpointError(
        new Error("Tools did not settle before the cancellation deadline; external effects are unknown"),
      );
      emit({ type: "run.failed", error: serializeError(failure) });
      throw failure;
    }
    if (
      !wasAborted &&
      !(error instanceof RunCancelledError) &&
      !(error instanceof RunBudgetExceededError) &&
      !(error instanceof RunCheckpointError)
    ) {
      if (
        pendingTools.executions.some(
          (execution, index) => execution !== undefined && pendingTools.outcomes[index] === undefined,
        )
      ) {
        requireReconciliation();
        const failure = new RunCheckpointError(
          new Error("Tool execution ended without a known outcome; host reconciliation is required"),
        );
        emit({ type: "run.failed", error: serializeError(failure) });
        throw failure;
      }
      if (pendingTools.appendAttempted === true) {
        requireReconciliation();
        const failure = new RunCheckpointError(error);
        emit({ type: "run.failed", error: serializeError(failure) });
        throw failure;
      }
      const outcomes = pendingTools.calls.map(
        (call, index) =>
          pendingTools.outcomes[index] ?? createSkippedToolOutcome(call, new FatalToolExecutionError(String(error))),
      );
      try {
        await context.append(
          outcomes.map((outcome) => outcome.message),
          { runId, step: pendingTools.step },
        );
        emitToolOutcomes(pendingTools.step, outcomes, emit);
      } catch (contextError) {
        requireReconciliation();
        const failure = new RunCheckpointError(contextError);
        emit({ type: "run.failed", error: serializeError(failure) });
        throw failure;
      }
      emit({ type: "run.failed", error: serializeError(error) });
      throw error;
    }
  }
  if (signal.reason instanceof RunCheckpointError) {
    requireReconciliation();
    emit({ type: "run.failed", error: serializeError(signal.reason) });
    throw signal.reason;
  }
  const budgetError =
    signal.reason instanceof RunBudgetExceededError
      ? signal.reason
      : error instanceof RunBudgetExceededError
        ? error
        : undefined;
  if (signal.aborted || error instanceof RunCancelledError) {
    const cancelled = error instanceof RunCancelledError ? error : new RunCancelledError(toReason(signal.reason));
    const reason = toReason(signal.reason);

    if (pendingTools !== undefined) {
      if (pendingTools.appendAttempted === true) {
        requireReconciliation();
        const failure = new RunCheckpointError(error);
        emit({ type: "run.failed", error: serializeError(failure) });
        throw failure;
      }
      const settledOutcomes = pendingTools.outcomes.filter(
        (outcome): outcome is ToolExecutionOutcome => outcome !== undefined,
      );
      const cancellationOutcomes = pendingTools.calls.map(
        (call, index) => pendingTools.outcomes[index] ?? createCancelledToolOutcome(call, cancelled),
      );
      try {
        await context.append(
          cancellationOutcomes.map((outcome) => outcome.message),
          { runId, step: pendingTools.step },
        );
      } catch (contextError) {
        requireReconciliation();
        emitToolOutcomes(pendingTools.step, cancellationOutcomes, emit);
        emit({ type: "run.failed", error: serializeError(contextError) });
        throw contextError;
      }
      emitToolOutcomes(pendingTools.step, budgetError === undefined ? settledOutcomes : cancellationOutcomes, emit);
    }

    if (budgetError !== undefined) {
      emit({
        type: "run.budget.exceeded",
        dimension: budgetError.dimension,
        limit: budgetError.limit,
        consumed: budgetError.consumed,
        budget: budget.snapshot(),
      });
      emit({ type: "run.failed", error: serializeError(budgetError) });
      throw budgetError;
    }
    emit(reason === undefined ? { type: "run.cancelled" } : { type: "run.cancelled", reason });
    throw cancelled;
  }

  if (budgetError !== undefined)
    emit({
      type: "run.budget.exceeded",
      dimension: budgetError.dimension,
      limit: budgetError.limit,
      consumed: budgetError.consumed,
      budget: budget.snapshot(),
    });
  emit({ type: "run.failed", error: serializeError(error) });
  throw error;
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new RunCancelledError(toReason(signal.reason));
  }
}

export async function receiveStepInput(
  context: Context,
  run: Pick<RunRecovery, "runId" | "signal" | "emit"> & { stepInputSource: StepInputSource | undefined },
  step: number,
  requireReconciliation: () => void,
): Promise<boolean> {
  const { runId, signal, emit, stepInputSource } = run;
  throwIfAborted(signal);
  if (stepInputSource === undefined) return false;
  const messages = await stepInputSource({ runId, step, signal });
  if (messages.length === 0) {
    throwIfAborted(signal);
    return false;
  }
  try {
    await context.append([...messages], { runId, step });
  } catch (error) {
    requireReconciliation();
    throw new RunCheckpointError(error);
  }
  emit({ type: "input.received", step, messages: [...messages] });
  throwIfAborted(signal);
  return true;
}

function toReason(reason: unknown): string | undefined {
  if (typeof reason === "string") return reason;
  if (reason instanceof Error) return reason.message;
  return undefined;
}

async function settleWithin(pending: readonly Promise<unknown>[], timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.allSettled(pending).then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

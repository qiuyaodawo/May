import type { ContextSnapshot, Message } from "../core/index.js";
import { utf8Bytes } from "../internal/utf8-bytes.js";

/** @experimental */
export interface ContextBudget {
  readonly contextWindowTokens?: number;
  readonly maxInputTokens?: number;
  readonly outputReserveTokens?: number;
  readonly toolReserveTokens?: number;
  readonly safetyMarginTokens?: number;
  readonly compactTriggerRatio?: number;
}

/** @experimental */
export interface ContextMeasurement {
  readonly inputTokens: number;
  readonly contextMessageCount: number;
}

/** @experimental */
export interface ContextInspection {
  readonly instructionsBytes: number;
  readonly messageBytes: number;
  readonly totalBytes: number;
  readonly messageCount: number;
  readonly messagesByRole: Readonly<Record<Message["role"], number>>;
  readonly toolResultCount: number;
  readonly estimatedTokens: number;
  readonly tokenEstimateMethod: "utf8-bytes/4";
  readonly effectiveTokens: number;
  readonly measurementMethod: "estimated" | "measured+estimated";
  readonly measuredInputTokens?: number;
  readonly estimatedTailTokens?: number;
  readonly contextWindowTokens?: number;
  readonly remainingTokens?: number;
  readonly usageRatio?: number;
  readonly reservedTokens?: number;
  readonly inputBudgetTokens?: number;
  readonly remainingInputTokens?: number;
  readonly compactTriggerTokens?: number;
  readonly shouldCompact?: boolean;
}

/** @experimental */
export function inspectContextSnapshot(
  snapshot: ContextSnapshot,
  options: {
    readonly budget?: ContextBudget;
    readonly measurement?: ContextMeasurement;
  } = {},
): ContextInspection {
  const budget = options.budget === undefined ? undefined : validateBudget(options.budget);
  const measurement = options.measurement === undefined ? undefined : validateMeasurement(options.measurement);
  const messagesByRole: Record<Message["role"], number> = {
    system: 0,
    user: 0,
    assistant: 0,
    tool: 0,
  };
  let messageBytes = 0;

  for (const message of snapshot.messages) {
    messagesByRole[message.role] += 1;
    messageBytes += utf8Bytes(JSON.stringify(message));
  }

  const instructionsBytes = utf8Bytes(snapshot.instructions ?? "");
  const totalBytes = instructionsBytes + messageBytes;
  const estimatedTokens = Math.ceil(totalBytes / 4);
  const measurementDetails = inspectMeasurement(snapshot, measurement);
  const effectiveTokens =
    measurementDetails.measuredInputTokens === undefined
      ? estimatedTokens
      : measurementDetails.measuredInputTokens + measurementDetails.estimatedTailTokens;
  const budgetDetails = budget ? createBudgetInspection(budget, effectiveTokens) : {};
  return {
    instructionsBytes,
    messageBytes,
    totalBytes,
    messageCount: snapshot.messages.length,
    messagesByRole,
    toolResultCount: messagesByRole.tool,
    estimatedTokens,
    tokenEstimateMethod: "utf8-bytes/4",
    effectiveTokens,
    ...measurementDetails,
    ...budgetDetails,
  };
}

function inspectMeasurement(
  snapshot: ContextSnapshot,
  measurement: ContextMeasurement | undefined,
):
  | { measurementMethod: "estimated"; measuredInputTokens?: never }
  | { measurementMethod: "measured+estimated"; measuredInputTokens: number; estimatedTailTokens: number } {
  if (measurement === undefined || measurement.contextMessageCount > snapshot.messages.length) {
    return { measurementMethod: "estimated" };
  }
  let bytes = 0;
  for (const message of snapshot.messages.slice(measurement.contextMessageCount)) {
    bytes += utf8Bytes(JSON.stringify(message));
  }
  return {
    measurementMethod: "measured+estimated",
    measuredInputTokens: measurement.inputTokens,
    estimatedTailTokens: Math.ceil(bytes / 4),
  };
}

function createBudgetInspection(
  budget: ContextBudget,
  effectiveTokens: number,
): Pick<
  ContextInspection,
  | "contextWindowTokens"
  | "remainingTokens"
  | "usageRatio"
  | "reservedTokens"
  | "inputBudgetTokens"
  | "remainingInputTokens"
  | "compactTriggerTokens"
  | "shouldCompact"
> {
  const contextWindowTokens = budget.contextWindowTokens ?? budget.maxInputTokens;
  if (contextWindowTokens === undefined) return {};
  const overhead = (budget.toolReserveTokens ?? 0) + (budget.safetyMarginTokens ?? 0);
  const reservedTokens = (budget.contextWindowTokens === undefined ? 0 : (budget.outputReserveTokens ?? 0)) + overhead;
  const inputBudgetTokens = Math.max(
    0,
    Math.min(contextWindowTokens - reservedTokens, (budget.maxInputTokens ?? Infinity) - overhead),
  );
  const triggerTokens =
    budget.compactTriggerRatio === undefined
      ? undefined
      : Math.floor(Math.min(contextWindowTokens * budget.compactTriggerRatio, inputBudgetTokens));
  return {
    contextWindowTokens,
    remainingTokens: Math.max(0, contextWindowTokens - effectiveTokens),
    usageRatio: effectiveTokens / contextWindowTokens,
    reservedTokens,
    inputBudgetTokens,
    remainingInputTokens: Math.max(0, inputBudgetTokens - effectiveTokens),
    ...(triggerTokens === undefined
      ? {}
      : {
          compactTriggerTokens: triggerTokens,
          shouldCompact: effectiveTokens >= triggerTokens,
        }),
  };
}

export function validateBudget(budget: ContextBudget): ContextBudget {
  validateOptionalInteger(budget.contextWindowTokens, "contextWindowTokens", 1);
  validateOptionalInteger(budget.maxInputTokens, "maxInputTokens", 1);
  validateOptionalInteger(budget.outputReserveTokens, "outputReserveTokens", 0);
  validateOptionalInteger(budget.toolReserveTokens, "toolReserveTokens", 0);
  validateOptionalInteger(budget.safetyMarginTokens, "safetyMarginTokens", 0);
  if (
    budget.compactTriggerRatio !== undefined &&
    (!Number.isFinite(budget.compactTriggerRatio) || budget.compactTriggerRatio <= 0 || budget.compactTriggerRatio >= 1)
  ) {
    throw new RangeError("compactTriggerRatio must be greater than 0 and less than 1");
  }
  return { ...budget };
}

export function validateMeasurement(measurement: ContextMeasurement): ContextMeasurement {
  validateInteger(measurement.inputTokens, "inputTokens", 0);
  validateInteger(measurement.contextMessageCount, "contextMessageCount", 0);
  return { ...measurement };
}

function validateOptionalInteger(value: number | undefined, name: string, minimum: number): void {
  if (value !== undefined) validateInteger(value, name, minimum);
}

function validateInteger(value: number, name: string, minimum: number): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(`${name} must be a safe integer greater than or equal to ${minimum}`);
  }
}

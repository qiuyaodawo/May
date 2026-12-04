import type { UsageCost } from "./pricing.js";
import type { Usage } from "./types.js";

/** @experimental */
export class MayError<Code extends string = string> extends Error {
  readonly code: Code;
  readonly toolUsage?: Usage;

  constructor(code: Code, message: string, options?: ErrorOptions & { readonly toolUsage?: Usage }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
    if (options?.toolUsage !== undefined) this.toolUsage = structuredClone(options.toolUsage);
  }
}

/** @experimental */
export class ConcurrentRunError extends MayError {
  constructor() {
    super("CONCURRENT_RUN", "This May runtime already has an active run");
  }
}

/** Marks a tool or ToolExecutor failure that must terminate the run.
 * @experimental
 */
export class FatalToolExecutionError extends MayError {
  constructor(message: string, options?: ErrorOptions & { readonly code?: string }) {
    super(options?.code ?? "FATAL_TOOL_EXECUTION", message, options);
  }
}

/** @experimental */
export class ToolSchedulerError extends MayError {
  constructor(message: string) {
    super("TOOL_SCHEDULER_ERROR", message);
  }
}

/** @experimental */
export class ToolUsageError extends MayError {
  readonly usage: Usage;

  constructor(message: string, usage: Usage, options?: ErrorOptions) {
    super("TOOL_USAGE_ERROR", message, options);
    this.usage = structuredClone(usage);
  }
}

/** @experimental */
export class ModelProtocolError extends MayError {
  constructor(message: string, options?: ErrorOptions) {
    super("MODEL_PROTOCOL_ERROR", message, options);
  }
}

/** @experimental */
export interface ModelResponseReceipt {
  readonly usage?: Usage;
  readonly cost?: UsageCost;
}

/** @experimental */
export interface ModelResponseValidationErrorOptions extends ErrorOptions, ModelResponseReceipt {}

/** @experimental */
export class ModelResponseValidationError extends ModelProtocolError {
  readonly responseCompleted = true;
  readonly usage?: Usage;
  readonly cost?: UsageCost;

  constructor(message: string, options: ModelResponseValidationErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    if (options.usage !== undefined) this.usage = structuredClone(options.usage);
    if (options.cost !== undefined) this.cost = structuredClone(options.cost);
  }
}

/** @experimental */
export class UnsupportedContentError extends MayError {
  readonly adapter: string;
  readonly contentType: string;
  readonly role: string;

  constructor(adapter: string, contentType: string, role: string) {
    super("UNSUPPORTED_CONTENT", `${adapter} does not support ${contentType} content in ${role} messages`);
    this.adapter = adapter;
    this.contentType = contentType;
    this.role = role;
  }
}

/** @experimental */
export class MaxStepsExceededError extends MayError {
  constructor(maxSteps: number) {
    super("MAX_STEPS_EXCEEDED", `Run exceeded the maximum of ${maxSteps} steps`);
  }
}

/** @experimental */
export class RunCancelledError extends MayError<"RUN_CANCELLED"> {
  constructor(reason?: string, options?: ErrorOptions) {
    super("RUN_CANCELLED", reason ?? "Run was cancelled", options);
  }
}

/** A failed durable barrier leaves external effects uncertain; reopen the Session.
 * @experimental
 */
export class RunCheckpointError extends MayError {
  constructor(cause: unknown) {
    super("RUN_CHECKPOINT_FAILED", `Run checkpoint failed: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    });
  }
}

/** @experimental */
export class ToolNotFoundError extends MayError {
  constructor(name: string) {
    super("TOOL_NOT_FOUND", `Tool \"${name}\" was not found`);
  }
}

/** @experimental */
export class ToolHookDeniedError extends MayError {
  constructor(reason: string) {
    super("TOOL_HOOK_DENIED", reason);
  }
}

/** @experimental */
export class HookExecutionError extends MayError {
  readonly hookName: string;

  constructor(cause: unknown, hookName: string) {
    super(
      "HOOK_EXECUTION_FAILED",
      `Hook ${hookName} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.hookName = hookName;
  }
}

/** @experimental */
export class ServerToolContinuationLimitError extends MayError {
  constructor(readonly continuations: number) {
    super(
      "SERVER_TOOL_CONTINUATION_LIMIT",
      `Server tool continuation limit exceeded after ${continuations} consecutive pauses`,
    );
  }
}

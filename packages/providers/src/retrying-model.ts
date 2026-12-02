import {
  serializeError,
  traceError,
  ModelProtocolError,
  ModelResponseValidationError,
  omitUndefined,
  type Model,
  type ModelContextCompactor,
  type ModelEvent,
  type ModelLimits,
  type ModelRequest,
  type ModelStreamOptions,
} from "@sortedyuan/may/core";
import { nextSleepChunkMs } from "./sleep-chunks.js";

const RETRYABLE_STATUSES = new Set([408, 409, 429]);
const RETRYABLE_CODES = new Set([
  "ECONNABORTED",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETDOWN",
  "ENETRESET",
  "ENETUNREACH",
  "EPIPE",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
]);
const RETRYABLE_PROVIDER_TYPES = new Set([
  "api_error",
  "internal_error",
  "overloaded_error",
  "rate_limit_error",
  "server_error",
]);

/** @experimental */
export interface ModelRetryContext {
  /** The attempt that just failed (one-based). */
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly signal: AbortSignal;
}

/** @experimental */
export interface RetryingModelOptions {
  /** Total attempts, including the initial request. Defaults to 3. */
  readonly maxAttempts?: number;
  /** Delay before the second attempt. Defaults to 500ms. */
  readonly baseDelayMs?: number;
  /** Upper bound for calculated delays. Defaults to 8 seconds. */
  readonly maxDelayMs?: number;
  /** Random variation applied to calculated delays. Defaults to 0.2. */
  readonly jitterRatio?: number;
  readonly shouldRetry?: (error: unknown, context: ModelRetryContext) => boolean;
  /** Test or host hook for delay scheduling. */
  readonly sleep?: (delayMs: number, signal: AbortSignal) => Promise<void>;
  /** Test or host hook for jitter. Must return a value from 0 through 1. */
  readonly random?: () => number;
}

/**
 * Retries one model request at a time. It never wraps an entire agent run, so
 * completed tool calls are not replayed when a later model request fails.
 * Once a content delta has reached the consumer, the attempt is never retried
 * because the model stream has no reset or retraction event.
 * @experimental
 */
export class RetryingModel implements Model {
  get supportsRequestRecording(): boolean {
    return this.model.supportsRequestRecording === true;
  }
  readonly reportsAttempts = true;
  get capabilityVersion(): string | undefined {
    return this.model.capabilityVersion;
  }
  get configuration(): NonNullable<Model["configuration"]> {
    return this.model.configuration ?? {};
  }
  get limits(): ModelLimits | undefined {
    return this.model.limits;
  }
  readonly contextCompactor?: ModelContextCompactor;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly jitterRatio: number;
  private readonly shouldRetry: NonNullable<RetryingModelOptions["shouldRetry"]>;
  private readonly sleep: NonNullable<RetryingModelOptions["sleep"]>;
  private readonly random: NonNullable<RetryingModelOptions["random"]>;

  constructor(
    private readonly model: Model,
    options: RetryingModelOptions = {},
  ) {
    if (model.contextCompactor !== undefined) {
      this.contextCompactor = model.contextCompactor;
    }
    this.maxAttempts = positiveInteger(options.maxAttempts ?? 3, "maxAttempts");
    this.baseDelayMs = nonNegativeNumber(options.baseDelayMs ?? 500, "baseDelayMs");
    this.maxDelayMs = nonNegativeNumber(options.maxDelayMs ?? 8_000, "maxDelayMs");
    if (this.baseDelayMs > this.maxDelayMs) {
      throw new RangeError("baseDelayMs cannot exceed maxDelayMs");
    }
    this.jitterRatio = ratio(options.jitterRatio ?? 0.2, "jitterRatio");
    this.shouldRetry = options.shouldRetry ?? defaultShouldRetryModelError;
    this.sleep = options.sleep ?? abortableSleep;
    this.random = options.random ?? Math.random;
  }

  async preflight(request: ModelRequest, options: ModelStreamOptions): Promise<void> {
    await this.model.preflight?.(request, options);
  }

  async *stream(request: ModelRequest, options: ModelStreamOptions): AsyncIterable<ModelEvent> {
    await this.preflight(request, options);
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      let completed = false;
      let emittedContent = false;
      let usage: import("@sortedyuan/may/core").Usage | undefined;
      const telemetry = options.attemptObserver?.start(attempt);
      try {
        for await (const event of this.model.stream(request, {
          ...options,
          ...(telemetry?.traceContext === undefined ? {} : { traceContext: telemetry.traceContext }),
        })) {
          if (options.signal.aborted) throw abortReason(options.signal);
          if ((event.type === "text.delta" || event.type === "reasoning.delta") && event.delta.length > 0) {
            emittedContent = true;
            telemetry?.content(event.type === "text.delta" ? "text" : "reasoning");
          }
          if (event.type === "server_tool.updated") {
            emittedContent = true;
            telemetry?.content("tool");
          }
          if (event.type === "response.completed") {
            if (completed) throw new ModelProtocolError("Model emitted more than one response.completed event");
            completed = true;
            usage = event.usage;
            if (event.message.content.some((part) => part.type === "text" && part.text.length > 0))
              telemetry?.content("text");
            if ((event.message.toolCalls?.length ?? 0) > 0) telemetry?.content("tool");
            if (event.message.content.some((part) => part.type !== "text")) telemetry?.content("other");
          }
          yield event;
        }
        if (!completed) throw new ModelProtocolError("Model stream ended without a response.completed event");
        telemetry?.end(omitUndefined({ status: "ok", completed, usage }));
        return;
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "RUN_CHECKPOINT_FAILED") throw error;
        if (error instanceof ModelResponseValidationError) {
          completed = error.responseCompleted;
          usage = error.usage;
        }
        telemetry?.end(
          omitUndefined({
            status: options.signal.aborted ? "cancelled" : "error",
            error: traceError(error),
            completed,
            usage,
          }),
        );
        const context: ModelRetryContext = {
          attempt,
          maxAttempts: this.maxAttempts,
          signal: options.signal,
        };
        if (
          options.signal.aborted ||
          completed ||
          emittedContent ||
          attempt >= this.maxAttempts ||
          !this.shouldRetry(error, context)
        ) {
          throw error;
        }

        const delayMs = this.retryDelay(error, attempt);
        yield {
          type: "retrying",
          attempt: attempt + 1,
          maxAttempts: this.maxAttempts,
          delayMs,
          error: serializeError(error),
        };
        const waitStarted = performance.now();
        try {
          await this.sleep(delayMs, options.signal);
        } finally {
          options.attemptObserver?.retryWait?.(performance.now() - waitStarted);
        }
      } finally {
        telemetry?.end(omitUndefined({ status: options.signal.aborted ? "cancelled" : "error", completed, usage }));
      }
    }
  }

  private retryDelay(error: unknown, failedAttempt: number): number {
    const requested = retryAfterMs(error);
    if (requested !== undefined) {
      // Never retry earlier than requested. Fail rather than exceed the host backoff budget.
      if (requested > this.maxDelayMs) throw error;
      return requested;
    }

    const exponential = Math.min(this.baseDelayMs * 2 ** (failedAttempt - 1), this.maxDelayMs);
    if (exponential === 0 || this.jitterRatio === 0) return exponential;

    const random = this.random();
    if (!Number.isFinite(random) || random < 0 || random > 1) {
      throw new RangeError("random must return a number from 0 through 1");
    }
    const factor = 1 - this.jitterRatio + random * this.jitterRatio * 2;
    return Math.round(Math.min(exponential * factor, this.maxDelayMs));
  }
}

/** @experimental */
export function withModelRetry(model: Model, options: RetryingModelOptions = {}): Model {
  return new RetryingModel(model, options);
}

/** @experimental */
export function defaultShouldRetryModelError(error: unknown): boolean {
  return classifyRetryable(error, new Set());
}

function classifyRetryable(error: unknown, seen: Set<unknown>): boolean {
  if (typeof error !== "object" || error === null || seen.has(error)) return false;
  seen.add(error);

  const candidate = error as Record<string, unknown>;
  if (candidate.name === "AbortError" || candidate.name === "RunCancelledError") {
    return false;
  }

  const status = candidate.status;
  if (typeof status === "number") {
    return RETRYABLE_STATUSES.has(status) || status >= 500;
  }

  for (const value of [candidate.code, candidate.errno]) {
    if (typeof value === "string" && RETRYABLE_CODES.has(value.toUpperCase())) {
      return true;
    }
  }

  if (
    typeof candidate.providerType === "string" &&
    RETRYABLE_PROVIDER_TYPES.has(candidate.providerType.toLowerCase())
  ) {
    return true;
  }
  if (candidate.name === "TimeoutError") return true;
  if (
    candidate.name === "TypeError" &&
    typeof candidate.message === "string" &&
    /fetch|network|socket|timed?\s*out/i.test(candidate.message)
  ) {
    return true;
  }

  return classifyRetryable(candidate.cause, seen);
}

function retryAfterMs(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const value = (error as { retryAfterMs?: unknown }).retryAfterMs;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

async function abortableSleep(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw abortReason(signal);
  if (delayMs <= 0) return;

  const deadline = performance.now() + delayMs;
  for (;;) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) return;
    const chunkMs = nextSleepChunkMs(remaining);
    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(abortReason(signal));
        return;
      }
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, chunkMs);
      const onAbort = () => {
        clearTimeout(timer);
        reject(abortReason(signal));
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
}

function abortReason(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  return new DOMException(
    typeof signal.reason === "string" ? signal.reason : "The operation was aborted",
    "AbortError",
  );
}

function positiveInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${field} must be a positive safe integer`);
  }
  return value;
}

function nonNegativeNumber(value: number, field: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${field} must be a non-negative finite number`);
  }
  return value;
}

function ratio(value: number, field: string): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${field} must be a number from 0 through 1`);
  }
  return value;
}

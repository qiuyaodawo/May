import {
  ModelResponseValidationError,
  omitUndefined,
  traceError,
  type Model,
  type ModelEvent,
  type ModelRequest,
  type ModelStreamOptions,
  type Usage,
} from "@sortedyuan/may/core";
import { defaultShouldRetryModelError } from "./retrying-model.js";

/** @experimental */
export interface FallbackModelOptions {
  readonly cooldownMs?: number;
  readonly shouldFallback?: (error: unknown) => boolean;
}

/** @experimental */
export class FallbackModel implements Model {
  readonly reportsAttempts = true;
  readonly supportsRequestRecording: boolean;
  readonly limits: Model["limits"];
  private readonly models: readonly Model[];
  private readonly cooldownMs: number;
  private readonly shouldFallback: (error: unknown) => boolean;
  private primaryAvailableAt = 0;

  constructor(primary: Model, backups: readonly Model[], options: FallbackModelOptions = {}) {
    if (backups.length === 0) throw new TypeError("FallbackModel requires at least one backup");
    this.models = [primary, ...backups];
    this.cooldownMs = options.cooldownMs ?? 0;
    if (!Number.isFinite(this.cooldownMs) || this.cooldownMs < 0) {
      throw new RangeError("cooldownMs must be a non-negative finite number");
    }
    this.shouldFallback = options.shouldFallback ?? defaultShouldRetryModelError;
    this.supportsRequestRecording = this.models.every((model) => model.supportsRequestRecording === true);
    const context = minimum(this.models.map((model) => model.limits?.contextWindowTokens));
    const input = minimum(this.models.map((model) => model.limits?.maxInputTokens));
    const output = minimum(this.models.map((model) => model.limits?.maxOutputTokens));
    this.limits =
      context === undefined && input === undefined && output === undefined
        ? undefined
        : omitUndefined({ contextWindowTokens: context, maxInputTokens: input, maxOutputTokens: output });
  }

  async *stream(request: ModelRequest, options: ModelStreamOptions): AsyncIterable<ModelEvent> {
    const candidates = performance.now() < this.primaryAvailableAt ? this.models.slice(1) : this.models;
    const observer = options.attemptObserver;
    let attempts = 0;
    for (const [index, model] of candidates.entries()) {
      options.signal.throwIfAborted();
      let visible = false;
      let completed = false;
      let usage: Usage | undefined;
      const attempt = model.reportsAttempts ? undefined : observer?.start(++attempts);
      const delegatedObserver =
        observer === undefined
          ? undefined
          : {
              start: () => observer.start(++attempts),
              retryWait: (duration: number) => observer.retryWait?.(duration),
            };
      const attemptOptions = {
        ...options,
        ...omitUndefined({
          traceContext: attempt?.traceContext,
          attemptObserver: model.reportsAttempts ? delegatedObserver : undefined,
        }),
      };
      try {
        await model.preflight?.(request, attemptOptions);
        for await (const event of model.stream(request, attemptOptions)) {
          options.signal.throwIfAborted();
          if (event.type === "response.completed") {
            completed = true;
            usage = event.usage;
            if (event.message.content.length > 0) attempt?.content("other");
            if ((event.message.toolCalls?.length ?? 0) > 0) attempt?.content("tool");
          } else if (event.type === "server_tool.updated") {
            visible = true;
            attempt?.content("tool");
          } else if ((event.type === "text.delta" || event.type === "reasoning.delta") && event.delta !== "") {
            visible = true;
            attempt?.content(event.type === "text.delta" ? "text" : "reasoning");
          }
          yield event;
        }
        attempt?.end(omitUndefined({ status: "ok", completed, usage }));
        return;
      } catch (error) {
        if (error instanceof ModelResponseValidationError) {
          completed = error.responseCompleted;
          usage = error.usage;
        }
        attempt?.end(
          omitUndefined({
            status: options.signal.aborted ? "cancelled" : "error",
            completed,
            usage,
            error: traceError(error),
          }),
        );
        if (
          options.signal.aborted ||
          completed ||
          visible ||
          index === candidates.length - 1 ||
          (error instanceof Error && "code" in error && error.code === "RUN_CHECKPOINT_FAILED") ||
          !this.shouldFallback(error)
        ) {
          throw error;
        }
        if (model === this.models[0]) this.primaryAvailableAt = performance.now() + this.cooldownMs;
      } finally {
        attempt?.end(omitUndefined({ status: options.signal.aborted ? "cancelled" : "error", completed, usage }));
      }
    }
  }
}

/** @experimental */
export function withModelFallback(primary: Model, backups: readonly Model[], options?: FallbackModelOptions): Model {
  return backups.length === 0 ? primary : new FallbackModel(primary, backups, options);
}

function minimum(values: readonly (number | undefined)[]): number | undefined {
  const known = values.filter((value) => value !== undefined);
  return known.length === 0 ? undefined : Math.min(...known);
}

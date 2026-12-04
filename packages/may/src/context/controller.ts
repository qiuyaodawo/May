import {
  HookExecutionError,
  RunCancelledError,
  RunCheckpointError,
  hasPendingServerToolInteraction,
  pendingServerToolInteractionIndex,
  jsonEqual,
  omitUndefined,
  trackUnresolvedClientToolCalls,
} from "../core/index.js";
import type { Context, Message, Usage } from "../core/index.js";

import type {
  ContextCompactionDetails,
  ContextCompactionFailure,
  ContextCompactionFailureSink,
  ContextCompactionOptions,
  ContextCompactionOutput,
  ContextCompactionResult,
  ContextCompactionSink,
  ContextCompactionStrategy,
} from "./compaction.js";
import { ContextCompactionExhaustedError } from "./compaction.js";
import {
  inspectContextSnapshot,
  validateBudget,
  validateMeasurement,
  type ContextBudget,
  type ContextInspection,
  type ContextMeasurement,
} from "./inspection.js";
import { EmergencyOverflowShrinkStrategy } from "./overflow-shrink.js";

export { inspectContextSnapshot, type ContextBudget, type ContextMeasurement } from "./inspection.js";

/** @experimental */
export interface ContextController {
  /** 保存替换后的 Context 成功时，释放恢复所需的旧状态。 */
  commitCompaction?(result: ContextCompactionResult): void;
  /** Request compaction at the next model snapshot, after the tool batch finishes. */
  requestCompaction?(strategy: ContextCompactionStrategy | undefined): void;
  /** Restore a replaced view if its checkpoint could not be persisted. */
  rollbackCompaction?(result: ContextCompactionResult): Promise<void>;
  /** Invalidate provider measurements when host instructions change. */
  invalidateMeasurement?(): void;
  inspect(): Promise<ContextInspection>;
  recordModelUsage?(usage: Usage, contextMessageCount: number): void;
  compact?(strategy?: ContextCompactionStrategy, options?: ContextCompactionOptions): Promise<ContextCompactionResult>;
  prepareForModel?(options?: ContextCompactionOptions): Promise<readonly ContextCompactionResult[]>;
  recoverOverflow?(
    targetRatio: number,
    options: ContextCompactionOptions & { readonly originalMessageBytes?: number },
  ): Promise<boolean>;
  setAutoCompactionSink?(sink: ContextCompactionSink | undefined): void;
  setAutoCompactionFailureSink?(sink: ContextCompactionFailureSink | undefined): void;
}

/** @experimental */
export interface SnapshotContextControllerOptions {
  readonly budget?: ContextBudget;
  readonly measurement?: ContextMeasurement;
  readonly compactionStrategy?: ContextCompactionStrategy;
  /** Return false when expectedMessages no longer matches atomically. */
  readonly replaceMessages?: (
    messages: readonly Message[],
    expectedMessages: readonly Message[],
  ) => boolean | void | Promise<boolean | void>;
  readonly autoCompactionStrategies?: readonly ContextCompactionStrategy[];
  readonly prepareReplacement?: (messages: readonly Message[]) => {
    readonly messages: readonly Message[];
    readonly instructions: string;
    commit(): void;
  };
  readonly emergencyOverflowRecovery?: boolean;
}

interface RequestedCompaction {
  readonly strategy: ContextCompactionStrategy;
}

/** @experimental */
export class SnapshotContextController implements ContextController {
  invalidateMeasurement(): void {
    this.measurement = undefined;
  }
  private readonly budget: ContextBudget | undefined;
  private readonly compactionStrategy: ContextCompactionStrategy | undefined;
  private readonly replaceMessages: SnapshotContextControllerOptions["replaceMessages"];
  private readonly autoCompactionStrategies: readonly ContextCompactionStrategy[];
  private readonly prepareReplacement: SnapshotContextControllerOptions["prepareReplacement"];
  private readonly emergencyOverflowRecovery: boolean;
  private autoCompactionSink: ContextCompactionSink | undefined;
  private autoCompactionFailureSink: ContextCompactionFailureSink | undefined;
  private measurement: ContextMeasurement | undefined;
  private compactionQueue: Promise<void> = Promise.resolve();
  private requestedCompaction: RequestedCompaction | undefined;
  private readonly replacements = new WeakMap<
    ContextCompactionResult,
    {
      messages: readonly Message[];
      measurement: ContextMeasurement | undefined;
      requestedCompaction: RequestedCompaction | undefined;
      commit: (() => void) | undefined;
    }
  >();

  requestCompaction(strategy: ContextCompactionStrategy | undefined): void {
    this.requestedCompaction = strategy === undefined ? undefined : { strategy };
  }

  commitCompaction(result: ContextCompactionResult): void {
    const previous = this.replacements.get(result);
    if (previous === undefined) return;
    if (previous?.requestedCompaction !== undefined && this.requestedCompaction === previous.requestedCompaction) {
      this.requestedCompaction = undefined;
    }
    this.replacements.delete(result);
    previous.commit?.();
  }

  async rollbackCompaction(result: ContextCompactionResult): Promise<void> {
    const previous = this.replacements.get(result);
    if (previous === undefined) return;
    const current = await this.context.snapshot();
    const tail = appendedTail(result.messages, current.messages);
    if (
      tail === undefined ||
      this.replaceMessages === undefined ||
      (await this.replaceMessages([...previous.messages, ...tail], current.messages)) === false
    ) {
      throw new Error("Cannot restore context after checkpoint failure: context changed");
    }
    this.measurement = previous.measurement;
    this.replacements.delete(result);
  }

  constructor(
    private readonly context: Context,
    options: SnapshotContextControllerOptions = {},
  ) {
    this.budget = options.budget === undefined ? undefined : validateBudget(options.budget);
    this.measurement = options.measurement === undefined ? undefined : validateMeasurement(options.measurement);
    this.compactionStrategy = options.compactionStrategy;
    this.replaceMessages = options.replaceMessages;
    this.autoCompactionStrategies = [...(options.autoCompactionStrategies ?? [])];
    this.prepareReplacement = options.prepareReplacement;
    this.emergencyOverflowRecovery = options.emergencyOverflowRecovery === true;
  }

  async recoverOverflow(
    targetRatio: number,
    options: ContextCompactionOptions & { readonly originalMessageBytes?: number },
  ): Promise<boolean> {
    if (!this.emergencyOverflowRecovery) return false;
    const strategy = new EmergencyOverflowShrinkStrategy(
      omitUndefined({ targetRatio, originalMessageBytes: options.originalMessageBytes }),
    );
    const result = await this.compact(strategy, options);
    if (!result.changed) return false;
    try {
      await this.autoCompactionSink?.(result, options);
      this.commitCompaction(result);
      return true;
    } catch (error) {
      await this.rollbackCompaction(result);
      throw error;
    }
  }

  async inspect(): Promise<ContextInspection> {
    return inspectContextSnapshot(await this.context.snapshot(), this.inspectionOptions());
  }

  recordModelUsage(usage: Usage, contextMessageCount: number): void {
    if (usage.inputTokens === undefined) return;
    this.measurement = validateMeasurement({
      inputTokens: usage.inputTokens,
      contextMessageCount,
    });
  }

  setAutoCompactionSink(sink: ContextCompactionSink | undefined): void {
    this.autoCompactionSink = sink;
  }

  setAutoCompactionFailureSink(sink: ContextCompactionFailureSink | undefined): void {
    this.autoCompactionFailureSink = sink;
  }

  async prepareForModel(options: ContextCompactionOptions = {}): Promise<readonly ContextCompactionResult[]> {
    const requested = this.requestedCompaction;
    const strategies =
      requested === undefined
        ? this.autoCompactionStrategies
        : [requested.strategy, ...this.autoCompactionStrategies.filter((strategy) => strategy !== requested.strategy)];
    if (strategies.length === 0) return [];
    throwIfAborted(options.signal);

    const snapshot = await this.context.snapshot();
    if (
      hasPendingServerToolInteraction(snapshot.messages) ||
      trackUnresolvedClientToolCalls(snapshot.messages).size > 0
    ) {
      return [];
    }
    const inspection = inspectContextSnapshot(snapshot, this.inspectionOptions());
    if (requested === undefined && inspection.shouldCompact !== true) return [];

    const results: ContextCompactionResult[] = [];
    const failures: ContextCompactionFailure[] = [];
    let currentInspection = inspection;
    for (const [index, strategy] of strategies.entries()) {
      const isRequestedStrategy = requested !== undefined && index === 0;
      let result: ContextCompactionResult;
      try {
        result = await this.enqueueCompaction(strategy, options, isRequestedStrategy ? requested : undefined);
      } catch (error) {
        throwIfAborted(options.signal);
        if (
          error instanceof HookExecutionError ||
          error instanceof RunCheckpointError ||
          error instanceof RunCancelledError
        )
          throw error;
        const failure: ContextCompactionFailure = {
          strategy: strategy.name,
          error: normalizeError(error),
          before: currentInspection,
          continuing: isRequestedStrategy ? false : index < strategies.length - 1,
        };
        failures.push(failure);
        await this.autoCompactionFailureSink?.(failure);
        if (isRequestedStrategy) throw error;
        continue;
      }
      currentInspection = result.after;
      if (result.changed) {
        try {
          await this.autoCompactionSink?.(result, options);
          this.commitCompaction(result);
        } catch (error) {
          await this.rollbackCompaction(result);
          throw error;
        }
        results.push(result);
      }
      if (isRequestedStrategy && this.requestedCompaction === requested) {
        this.requestedCompaction = undefined;
      }
      if (result.terminal === true || currentInspection.shouldCompact !== true) {
        break;
      }
    }

    if (this.requestedCompaction === requested) this.requestedCompaction = undefined;

    if (currentInspection.shouldCompact === true) {
      currentInspection = await this.inspect();
    }
    if (currentInspection.shouldCompact === true) {
      throw new ContextCompactionExhaustedError(currentInspection, failures);
    }
    return results;
  }

  compact(
    strategy = this.compactionStrategy,
    options: ContextCompactionOptions = {},
  ): Promise<ContextCompactionResult> {
    return this.enqueueCompaction(
      strategy,
      options,
      this.requestedCompaction?.strategy === strategy ? this.requestedCompaction : undefined,
    );
  }

  private enqueueCompaction(
    strategy: ContextCompactionStrategy | undefined,
    options: ContextCompactionOptions,
    requestedCompaction: RequestedCompaction | undefined,
  ): Promise<ContextCompactionResult> {
    const result = this.compactionQueue.then(() => this.compactExclusive(strategy, options, requestedCompaction));
    this.compactionQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async compactExclusive(
    strategy: ContextCompactionStrategy | undefined,
    options: ContextCompactionOptions,
    requestedCompaction: RequestedCompaction | undefined,
  ): Promise<ContextCompactionResult> {
    throwIfAborted(options.signal);
    if (strategy === undefined) {
      throw new Error("No context compaction strategy is configured");
    }
    if (strategy.name.trim() === "") {
      throw new Error("Context compaction strategy name cannot be empty");
    }
    if (this.replaceMessages === undefined) {
      throw new Error("The active context does not support compaction");
    }

    let sourceSnapshot = await this.context.snapshot();
    let before = inspectContextSnapshot(sourceSnapshot, this.inspectionOptions());
    let outerConflicts = 0;

    while (true) {
      const protectedIndex = pendingServerToolInteractionIndex(sourceSnapshot.messages);
      const protectedTail = protectedIndex === undefined ? [] : sourceSnapshot.messages.slice(protectedIndex);
      const output = normalizeCompactionOutput(
        await strategy.compact(
          {
            ...sourceSnapshot,
            messages: sourceSnapshot.messages.slice(0, protectedIndex),
          },
          options,
        ),
      );
      throwIfAborted(options.signal);

      let conflicts = 0;
      while (true) {
        if (++conflicts > 16) throw new Error("Context changed repeatedly during compaction; retry when idle");
        const latestSnapshot = await this.context.snapshot();
        throwIfAborted(options.signal);
        const tail = appendedTail(sourceSnapshot.messages, latestSnapshot.messages);
        if (tail === undefined) {
          if (++outerConflicts > 16) throw new Error("Context changed repeatedly during compaction; retry when idle");
          // Another replacement won the race. Re-run the strategy against that
          // history instead of overwriting it with a stale result.
          sourceSnapshot = latestSnapshot;
          before = inspectContextSnapshot(sourceSnapshot, this.inspectionOptions());
          break;
        }

        const compactedMessages = [...output.messages, ...protectedTail];
        const candidate = [...compactedMessages, ...tail];
        const changed = !messagesEqual(candidate, latestSnapshot.messages);
        const replacement = changed ? this.prepareReplacement?.(candidate) : undefined;
        const messages = replacement?.messages ?? candidate;
        if (!changed) {
          if (output.effectiveTokens !== undefined) {
            this.applyCompactionMeasurement(output.effectiveTokens, output.messages.length);
          }
          const after = inspectContextSnapshot(latestSnapshot, this.inspectionOptions());
          return {
            strategy: strategy.name,
            changed,
            messages,
            before,
            after,
            ...(output.terminal === true ? { terminal: true } : {}),
          };
        }

        const replaced = await this.replaceMessages(messages, latestSnapshot.messages);
        if (replaced === false) continue;

        const previousMeasurement = this.measurement;
        this.applyCompactionMeasurement(
          replacement === undefined ? output.effectiveTokens : undefined,
          output.messages.length,
        );
        const afterSnapshot = await this.context.snapshot();
        const after = inspectContextSnapshot(
          replacement === undefined ? afterSnapshot : { ...afterSnapshot, instructions: replacement.instructions },
          this.inspectionOptions(),
        );
        const result: ContextCompactionResult = {
          strategy: strategy.name,
          changed,
          messages: [...afterSnapshot.messages],
          before,
          after,
          ...(output.terminal === true ? { terminal: true } : {}),
        };
        this.replacements.set(result, {
          messages: latestSnapshot.messages,
          measurement: previousMeasurement,
          requestedCompaction,
          commit: replacement?.commit,
        });
        return result;
      }
    }
  }

  private applyCompactionMeasurement(effectiveTokens: number | undefined, compactedMessageCount: number): void {
    this.measurement =
      effectiveTokens === undefined
        ? undefined
        : validateMeasurement({
            inputTokens: effectiveTokens,
            contextMessageCount: compactedMessageCount,
          });
  }

  private inspectionOptions(): {
    budget?: ContextBudget;
    measurement?: ContextMeasurement;
  } {
    return omitUndefined({ budget: this.budget, measurement: this.measurement });
  }
}

function appendedTail(source: readonly Message[], latest: readonly Message[]): readonly Message[] | undefined {
  if (latest.length < source.length) return undefined;
  for (const [index, message] of source.entries()) {
    const latestMessage = latest[index];
    if (latestMessage === undefined || !messagesEqual([message], [latestMessage])) return undefined;
  }
  return latest.slice(source.length);
}

function messagesEqual(left: readonly Message[], right: readonly Message[]): boolean {
  return jsonEqual(left, right);
}

function normalizeCompactionOutput(output: ContextCompactionOutput): ContextCompactionDetails {
  if (Array.isArray(output)) return { messages: output };
  if (typeof output !== "object" || output === null || !("messages" in output) || !Array.isArray(output.messages)) {
    throw new TypeError("Context compaction strategy must return messages");
  }
  if (
    output.effectiveTokens !== undefined &&
    (!Number.isSafeInteger(output.effectiveTokens) || output.effectiveTokens < 0)
  ) {
    throw new RangeError("effectiveTokens must be a non-negative safe integer");
  }
  if (output.terminal !== undefined && typeof output.terminal !== "boolean") {
    throw new TypeError("terminal must be a boolean");
  }
  return omitUndefined({
    messages: output.messages,
    effectiveTokens: output.effectiveTokens,
    terminal: output.terminal,
  });
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted !== true) return;
  const reason: unknown = signal.reason;
  if (reason instanceof RunCancelledError) throw reason;
  throw new RunCancelledError(typeof reason === "string" ? reason : "Context compaction cancelled", { cause: reason });
}

function normalizeError(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error(String(error));
}

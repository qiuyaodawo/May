import { jsonEqual, omitUndefined } from "../core/index.js";
import type { Context, ContextSnapshot, Message, SnapshotOptions } from "../core/index.js";

import { SnapshotContextController } from "./controller.js";
import { PruneOldToolResultsStrategy } from "./prune-old-tool-results.js";
import type { ContextFactory, ContextFactoryOptions, ManagedContext } from "./factory.js";
import { IncrementalInstructionTracker, isInstructionDelta } from "./incremental-instructions.js";
import { hasUnresolvedClientToolCalls } from "../internal/unresolved-tool-calls.js";
import { hasPendingServerToolInteraction } from "../core/index.js";

/** @experimental */
export class InMemoryContextFactory implements ContextFactory {
  create(options: ContextFactoryOptions): ManagedContext {
    const entries = options.instructionEntriesSource;
    const tracker = entries === undefined ? undefined : new IncrementalInstructionTracker(entries());
    const context = new ReplaceableInMemoryContext({
      ...omitUndefined({
        instructionsSource: tracker === undefined ? options.instructionsSource : () => tracker.instructions,
        instructions: options.instructions,
      }),
      ...(options.messages === undefined
        ? {}
        : {
            messages:
              tracker === undefined
                ? [...options.messages]
                : options.messages.filter((message) => !isInstructionDelta(message)),
          }),
      ...(options.metadata === undefined ? {} : { metadata: { ...options.metadata } }),
    });
    const controller = new SnapshotContextController(context, {
      ...omitUndefined({
        budget: options.budget,
        measurement: options.measurement,
        autoCompactionStrategies: options.autoCompactionStrategies,
        emergencyOverflowRecovery: options.emergencyOverflowRecovery,
      }),
      compactionStrategy: options.compactionStrategy ?? new PruneOldToolResultsStrategy(),
      replaceMessages: (messages, expectedMessages) => context.replaceMessages(messages, expectedMessages),
      ...(tracker === undefined
        ? {}
        : {
            prepareReplacement: (messages) => ({
              ...tracker.prepareEpoch(),
              messages: messages.filter((message) => !isInstructionDelta(message)),
            }),
          }),
    });
    return {
      context: new ModelViewContext(context, controller, tracker, entries),
      controller,
    };
  }
}

class ModelViewContext implements Context {
  constructor(
    private readonly context: ReplaceableInMemoryContext,
    private readonly controller: SnapshotContextController,
    private readonly tracker: IncrementalInstructionTracker | undefined,
    private readonly entries: ContextFactoryOptions["instructionEntriesSource"],
  ) {}

  async snapshot(options?: SnapshotOptions): Promise<ContextSnapshot> {
    options?.signal?.throwIfAborted();
    if (this.tracker !== undefined && this.entries !== undefined && this.context.canAppendInstructionDelta()) {
      const delta = this.tracker.update(this.entries());
      if (delta !== undefined) await this.context.append([delta]);
    }
    if (options?.skipAutomaticCompaction !== true) await this.controller.prepareForModel(options);
    return this.context.snapshot();
  }

  append(messages: Message[]): Promise<void> {
    return this.context.append(messages);
  }
}

class ReplaceableInMemoryContext implements Context {
  private readonly instructionsSource: (() => string) | undefined;
  private readonly instructions: string | undefined;
  private readonly messages: Message[];
  private readonly metadata: Record<string, unknown> | undefined;

  constructor(options: {
    instructionsSource?: () => string;
    instructions?: string;
    messages?: Message[];
    metadata?: Record<string, unknown>;
  }) {
    this.instructions = options.instructions;
    this.instructionsSource = options.instructionsSource;
    this.messages = structuredClone(options.messages ?? []);
    this.metadata = structuredClone(options.metadata);
  }

  async snapshot(): Promise<ContextSnapshot> {
    const instructions = this.instructionsSource?.() ?? this.instructions;
    return {
      messages: structuredClone(this.messages),
      ...(instructions === undefined ? {} : { instructions }),
      ...(this.metadata === undefined ? {} : { metadata: structuredClone(this.metadata) }),
    };
  }

  async append(messages: Message[]): Promise<void> {
    this.messages.push(...structuredClone(messages));
  }

  canAppendInstructionDelta(): boolean {
    return !hasUnresolvedClientToolCalls(this.messages) && !hasPendingServerToolInteraction(this.messages);
  }

  replaceMessages(messages: readonly Message[], expectedMessages: readonly Message[]): boolean {
    if (!jsonEqual(this.messages, expectedMessages)) {
      return false;
    }
    this.messages.splice(0, this.messages.length, ...structuredClone(messages));
    return true;
  }
}

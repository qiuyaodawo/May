import type { AssistantMessage, ContentPart, ServerToolCall, ToolCall, Usage, UserMessage } from "./types.js";
import type { RunBudgetSnapshot } from "./budget.js";

/** @public */
export interface SerializedError {
  name: string;
  message: string;
  code?: string;
  feedback?: string;
}

/** @experimental */
export interface RunResult {
  /** Present only when the host ended this Run at a safe boundary, not task completion. */
  finishReason?: "yielded";
  runId: string;
  steps: number;
  modelCalls: number;
  toolCalls: number;
  message: AssistantMessage;
  /** Aggregate usage across every completed model call in the run. */
  usage?: Usage;
  budget?: RunBudgetSnapshot;
}

/** @experimental */
export type MayEventPayload =
  | { type: "run.budget.exceeded"; dimension: string; limit: number; consumed: number; budget: RunBudgetSnapshot }
  | { type: "run.started"; continuation?: boolean }
  | { type: "step.started"; step: number }
  | { type: "step.completed"; step: number }
  | { type: "input.received"; step: number; messages: readonly UserMessage[] }
  | { type: "input.generated"; step: number; messages: readonly UserMessage[]; reason: string }
  | { type: "model.started"; step: number }
  | { type: "model.server_tool.updated"; step: number; call: ServerToolCall }
  | { type: "model.text.delta"; step: number; delta: string }
  | { type: "model.reasoning.delta"; step: number; delta: string }
  | {
      type: "model.retrying";
      step: number;
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      error: SerializedError;
    }
  | {
      type: "model.completed";
      step: number;
      message: AssistantMessage;
      contextMessageCount: number;
      usage?: Usage;
    }
  | { type: "tool.started"; step: number; call: ToolCall; input?: unknown }
  | {
      type: "tool.output.delta";
      step: number;
      call: ToolCall;
      delta: string;
      channel?: string;
    }
  | {
      type: "tool.progress";
      step: number;
      call: ToolCall;
      message: string;
      data?: unknown;
    }
  | {
      type: "tool.completed";
      step: number;
      call: ToolCall;
      output: unknown;
      /** 本次执行提供给模型的内容，供持久化和恢复使用。 */
      content: ContentPart[];
      usage?: Usage;
    }
  | {
      type: "tool.failed";
      step: number;
      call: ToolCall;
      error: SerializedError;
      usage?: Usage;
    }
  | { type: "run.completed"; result: RunResult }
  | { type: "run.yielded"; result: RunResult }
  | { type: "run.failed"; error: SerializedError }
  | { type: "run.cancelled"; reason?: string };

/** @experimental */
export type MayEvent = MayEventPayload & {
  runId: string;
  seq: number;
  timestamp: number;
};

/** @experimental */
export function serializeError(error: unknown): SerializedError {
  if (error instanceof Error) {
    const result: SerializedError = {
      name: error.name,
      message: error.message,
    };

    if ("code" in error && typeof error.code === "string") {
      result.code = error.code;
    }
    if (result.code === "PERMISSION_DENIED" && "feedback" in error && typeof error.feedback === "string") {
      result.feedback = error.feedback;
    }

    return result;
  }

  return {
    name: "Error",
    message: typeof error === "string" ? error : "Unknown error",
  };
}

/** @experimental */
export function isStreamingMayEvent(event: MayEvent): boolean {
  return (
    event.type === "model.text.delta" ||
    event.type === "model.reasoning.delta" ||
    event.type === "model.server_tool.updated" ||
    event.type === "tool.output.delta" ||
    event.type === "tool.progress"
  );
}

/** @experimental */
export interface AsyncEventQueueOptions<T> {
  /** Preferred maximum; non-droppable values may temporarily exceed it. */
  readonly maxBufferedValues?: number;
  /** Values that may be discarded under buffer pressure. */
  readonly isDroppable?: (value: T) => boolean;
}

/** @experimental */
export class AsyncEventQueue<T> implements AsyncIterable<T> {
  private readonly values: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private readonly maxBufferedValues: number | undefined;
  private readonly isDroppable: (value: T) => boolean;
  private closed = false;

  constructor(options: AsyncEventQueueOptions<T> = {}) {
    if (
      options.maxBufferedValues !== undefined &&
      (!Number.isSafeInteger(options.maxBufferedValues) || options.maxBufferedValues < 1)
    ) {
      throw new RangeError("maxBufferedValues must be a positive safe integer");
    }
    this.maxBufferedValues = options.maxBufferedValues;
    this.isDroppable = options.isDroppable ?? (() => false);
  }

  push(value: T): void {
    if (this.closed) return;

    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value, done: false });
    } else {
      if (this.maxBufferedValues !== undefined && this.values.length >= this.maxBufferedValues) {
        const droppableIndex = this.values.findIndex(this.isDroppable);
        if (droppableIndex >= 0) {
          this.values.splice(droppableIndex, 1);
        } else if (this.isDroppable(value)) {
          return;
        }
      }
      this.values.push(value);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;

    for (const waiter of this.waiters.splice(0)) {
      waiter({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    let ended = false;
    const pending = new Set<(value: IteratorResult<T>) => void>();
    return {
      next: () => {
        if (ended) return Promise.resolve({ value: undefined, done: true });
        const value = this.values.shift();
        if (value !== undefined) {
          return Promise.resolve({ value, done: false });
        }

        if (this.closed) {
          return Promise.resolve({ value: undefined, done: true });
        }

        return new Promise<IteratorResult<T>>((resolve) => {
          const waiter = (result: IteratorResult<T>) => {
            pending.delete(waiter);
            resolve(result);
          };
          pending.add(waiter);
          this.waiters.push(waiter);
        });
      },
      return: () => {
        ended = true;
        for (const waiter of pending) {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          waiter({ value: undefined, done: true });
        }
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

import type { RunBudget } from "./budget.js";
import type { Context } from "./context.js";
import type { MayEvent, MayEventPayload, RunResult } from "./events.js";
import type { HookDefinition, HookDispatcher } from "./hooks.js";
import type { Model, ModelResponseFormat } from "./model.js";
import type { ModelRequestSink } from "./request-recording.js";
import type { Tool, ToolExecutor, ToolScheduler } from "./tool.js";
import type { TraceAttributes, TraceContext, Tracer } from "./tracing.js";
import type { Message, UserMessage } from "./types.js";

/** @experimental */
export interface MayOptions {
  model: Model;
  responseFormat?: ModelResponseFormat;
  hooks?: HookDispatcher;
  tools?: Iterable<Tool>;
  toolSource?: () => Iterable<Tool>;
  toolScope?: () => Readonly<Record<string, string>>;
  context: Context;
  recoverContextOverflow?: (
    targetRatio: number,
    options: {
      readonly runId: string;
      readonly step: number;
      readonly signal: AbortSignal;
      readonly originalMessageBytes: number;
    },
  ) => Promise<boolean>;
  /** Omit for 16. null disables this ceiling, leaving RunBudget limits intact. */
  maxSteps?: number | null;
  runBudget?: RunBudget;
  toolExecutor?: ToolExecutor;
  toolScheduler?: ToolScheduler;
  toolSettleTimeoutMs?: number;
  concurrentRuns?: "reject" | "allow";
  maxBufferedEvents?: number;
  tracer?: Tracer;
  traceAttributes?: TraceAttributes;
}

/** @experimental */
export interface RunOptions {
  maxServerToolContinuations?: number;
  readonly recordRequest?: ModelRequestSink;
  shouldYield?: () => boolean;
  stepInputSource?: StepInputSource;
  runBudget?: RunBudget;
  input: string | UserMessage;
  checkpoint?: RunCheckpoint;
  signal?: AbortSignal;
  traceContext?: TraceContext;
  traceAttributes?: TraceAttributes;
}

/** @experimental */
export interface ContinueOptions {
  maxServerToolContinuations?: number;
  readonly recordRequest?: ModelRequestSink;
  shouldYield?: () => boolean;
  stepInputSource?: StepInputSource;
  runBudget?: RunBudget;
  checkpoint?: RunCheckpoint;
  signal?: AbortSignal;
  traceContext?: TraceContext;
  traceAttributes?: TraceAttributes;
}

/** @experimental */
export interface RunHandle {
  readonly id: string;
  readonly events: AsyncIterable<MayEvent>;
  readonly result: Promise<RunResult>;
  readonly traceContext?: TraceContext;
  cancel(reason?: string): void;
}

/** @experimental */
export type RunCheckpointEvent = Extract<
  MayEventPayload,
  {
    type:
      | "run.started"
      | "model.completed"
      | "tool.started"
      | "tool.completed"
      | "tool.failed"
      | "run.yielded"
      | "input.generated";
  }
> & { readonly runId: string };

/** @experimental */
export type RunCheckpoint = (event: RunCheckpointEvent) => Promise<void>;

/** @experimental */
export type StepInputSource = (boundary: {
  readonly runId: string;
  readonly step: number;
  readonly signal: AbortSignal;
}) => Promise<readonly UserMessage[]>;

/** @experimental */
export interface RuntimeDescriptor {
  readonly id: string;
  readonly version: string;
  readonly stateVersion?: number;
}

/** @experimental */
export interface AgentRuntime {
  readonly supportsRequestRecording?: boolean;
  readonly descriptor?: RuntimeDescriptor;
  readonly supportedHooks?: readonly HookDefinition<unknown>[];
  run(options: RunOptions): RunHandle;
  continue(options?: ContinueOptions): RunHandle;
  appendMessages(messages: Message[]): Promise<void>;
  saveState?(): unknown | Promise<unknown>;
  restoreState?(state: unknown): void | Promise<void>;
  migrateState?(saved: RuntimeDescriptor, state: unknown): unknown | Promise<unknown>;
  close?(): void | Promise<void>;
}

/** @experimental */
export type RuntimeFactory = (options: MayOptions) => AgentRuntime | Promise<AgentRuntime>;

/** @experimental */
export const DEFAULT_RUNTIME_DESCRIPTOR: RuntimeDescriptor = Object.freeze({ id: "may", version: "1" });

/** @experimental */
export function validateRuntimeDescriptor(value: RuntimeDescriptor): void {
  if (typeof value.id !== "string" || value.id.trim() === "") throw new TypeError("Runtime id cannot be empty");
  if (typeof value.version !== "string" || value.version.trim() === "")
    throw new TypeError("Runtime version cannot be empty");
  if (value.stateVersion !== undefined && (!Number.isSafeInteger(value.stateVersion) || value.stateVersion < 1))
    throw new TypeError("Runtime stateVersion must be a positive safe integer");
}

/** @experimental */
export function runtimeDescriptorsEqual(left: RuntimeDescriptor, right: RuntimeDescriptor): boolean {
  return left.id === right.id && left.version === right.version && left.stateVersion === right.stateVersion;
}

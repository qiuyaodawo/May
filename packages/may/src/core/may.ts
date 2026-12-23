import type { Context } from "./context.js";
import { ModelExecution, type RunUsage } from "./model-execution.js";
import { resolveRunBudget, RunBudgetMeter, RunBudgetExceededError, type RunBudget } from "./budget.js";
import {
  ConcurrentRunError,
  MaxStepsExceededError,
  ModelProtocolError,
  RunCancelledError,
  RunCheckpointError,
  ServerToolContinuationLimitError,
} from "./errors.js";
import {
  AsyncEventQueue,
  isStreamingMayEvent,
  serializeError,
  type MayEvent,
  type MayEventPayload,
  type RunResult,
} from "./events.js";
import type { Model } from "./model.js";
import { randomUUID } from "node:crypto";
import type { ModelRequestSink } from "./request-recording.js";
import { runtimeHooks, RUNTIME_HOOKS } from "./hooks.js";
import {
  DEFAULT_RUNTIME_DESCRIPTOR,
  type AgentRuntime,
  type ContinueOptions,
  type MayOptions,
  type RunCheckpoint,
  type RunHandle,
  type RunOptions,
  type StepInputSource,
} from "./runtime.js";
import { jsonEqual } from "./json-equal.js";
import { omitUndefined } from "./omit-undefined.js";
import { directToolExecutor, sequentialToolScheduler } from "./tool.js";
import { ToolRegistry } from "./tool-registry.js";
import { ToolRunner } from "./tool-runner.js";
import {
  endTraceSpan,
  startTraceSpan,
  traceError,
  type TraceAttributes,
  type TraceContext,
  type Tracer,
} from "./tracing.js";
import { aggregateUsage as mergeUsage } from "./usage-totals.js";
import { traceOperation, usageTraceAttributes } from "./run-tracing.js";
import { failRun, receiveStepInput, throwIfAborted, type PendingTools } from "./run-recovery.js";
import { bindRuntimeHooks, type RuntimeHookDispatch } from "./runtime-hook-dispatch.js";
import { userMessage, type AssistantMessage, type Message, type Usage, type UserMessage } from "./types.js";

interface RunExecution {
  readonly maxServerToolContinuations: number;
  readonly tools: ToolRegistry;
  readonly scope: Readonly<Record<string, string>>;
  readonly runId: string;
  readonly input: UserMessage | undefined;
  readonly signal: AbortSignal;
  readonly emit: (event: MayEventPayload) => void;
  readonly runTraceContext: TraceContext | undefined;
  readonly checkpoint: RunCheckpoint | undefined;
  readonly budget: RunBudgetMeter;
  readonly shouldYield: (() => boolean) | undefined;
  readonly stepInputSource: StepInputSource | undefined;
  readonly abortPending: (reason: unknown) => void;
  readonly recordRequest: ModelRequestSink | undefined;
}

/** @experimental */
export class May implements AgentRuntime {
  get supportsRequestRecording(): boolean {
    return this.model.supportsRequestRecording === true;
  }
  readonly descriptor = DEFAULT_RUNTIME_DESCRIPTOR;
  readonly supportedHooks = RUNTIME_HOOKS;
  private readonly transform: RuntimeHookDispatch["transform"];
  private readonly observe: RuntimeHookDispatch["observe"];
  private readonly model: Model;
  private readonly modelExecution: ModelExecution;
  private readonly context: Context;
  private readonly tools: ToolRegistry;
  private readonly toolSource: MayOptions["toolSource"];
  private readonly toolScope: MayOptions["toolScope"];
  private readonly maxSteps: number | null;
  private readonly runBudget: Readonly<RunBudget>;
  private readonly toolRunner: ToolRunner;
  private readonly concurrentRuns: "reject" | "allow";
  private readonly maxBufferedEvents: number;
  private readonly tracer: Tracer | undefined;
  private readonly traceAttributes: TraceAttributes;
  private activeRuns = 0;
  private unsafeToReuse = false;
  private readonly toolSettleTimeoutMs: number;

  constructor(options: MayOptions) {
    const maxSteps = options.maxSteps === undefined ? 16 : options.maxSteps;
    if (maxSteps !== null && (!Number.isSafeInteger(maxSteps) || maxSteps < 1)) {
      throw new RangeError("maxSteps must be a positive integer");
    }

    this.toolSettleTimeoutMs = options.toolSettleTimeoutMs ?? 2000;
    if (
      !Number.isSafeInteger(this.toolSettleTimeoutMs) ||
      this.toolSettleTimeoutMs < 1 ||
      this.toolSettleTimeoutMs > 2_147_483_647
    )
      throw new RangeError("toolSettleTimeoutMs must be a valid positive timer duration");
    const tools = new ToolRegistry(options.tools);

    this.model = options.model;
    const { transform, observe } = bindRuntimeHooks(options.hooks);
    this.transform = transform;
    this.observe = observe;
    this.context = options.context;
    this.modelExecution = new ModelExecution(
      options.model,
      maxSteps,
      options.responseFormat === undefined ? undefined : structuredClone(options.responseFormat),
      options.context,
      options.recoverContextOverflow,
      options.tracer,
      transform,
      observe,
      () => {
        this.unsafeToReuse = true;
      },
    );
    this.tools = tools;
    this.toolSource = options.toolSource;
    this.toolScope = options.toolScope;
    this.maxSteps = maxSteps;
    this.runBudget = resolveRunBudget(options.runBudget);
    this.toolRunner = new ToolRunner(
      options.toolExecutor ?? directToolExecutor,
      options.toolScheduler ?? sequentialToolScheduler,
      options.tracer,
      transform,
      observe,
    );
    this.concurrentRuns = options.concurrentRuns ?? "reject";
    this.maxBufferedEvents = options.maxBufferedEvents ?? 1024;
    if (!Number.isSafeInteger(this.maxBufferedEvents) || this.maxBufferedEvents < 1) {
      throw new RangeError("maxBufferedEvents must be a positive safe integer");
    }
    this.tracer = options.tracer;
    this.traceAttributes = { ...(options.traceAttributes ?? {}) };
  }

  run(options: RunOptions): RunHandle {
    return this.start(typeof options.input === "string" ? userMessage(options.input) : options.input, options);
  }

  /** Continue from the existing context without appending a user message. */
  continue(options: ContinueOptions = {}): RunHandle {
    return this.start(undefined, options);
  }

  private start(input: UserMessage | undefined, options: ContinueOptions): RunHandle {
    const maxServerToolContinuations = options.maxServerToolContinuations ?? 8;
    if (!Number.isSafeInteger(maxServerToolContinuations) || maxServerToolContinuations < 0)
      throw new RangeError("maxServerToolContinuations must be a non-negative safe integer");
    const {
      signal: externalSignal,
      traceContext: parentTraceContext,
      traceAttributes: runTraceAttributes,
      checkpoint,
      runBudget: budgetOverride,
      shouldYield,
      stepInputSource,
      recordRequest,
    } = options;
    if (recordRequest !== undefined && this.model.supportsRequestRecording !== true)
      throw new Error("Model does not support complete request recording");
    if (this.unsafeToReuse)
      throw new RunCheckpointError(
        new Error("Tool outcomes or Context are uncertain; reconcile before creating a new runtime"),
      );
    const budget = new RunBudgetMeter(resolveRunBudget(this.runBudget, budgetOverride));
    if (this.concurrentRuns === "reject" && this.activeRuns > 0) {
      throw new ConcurrentRunError();
    }
    // Resolve before touching Context or run bookkeeping; never mid-step.
    const tools = ToolRegistry.compose(this.tools, this.toolSource?.() ?? []).snapshot();
    const scope = Object.freeze({ ...this.toolScope?.() });
    if (Object.values(scope).some((value) => typeof value !== "string"))
      throw new TypeError("Tool scope values must be strings");
    this.activeRuns += 1;
    const runId = createRunId();
    const events = new AsyncEventQueue<MayEvent>({
      maxBufferedValues: this.maxBufferedEvents,
      isDroppable: isStreamingMayEvent,
    });
    const controller = new AbortController();
    const maxDurationMs = budget.limits.maxDurationMs;
    const timer =
      maxDurationMs === undefined
        ? undefined
        : setTimeout(() => {
            controller.abort(new RunBudgetExceededError("durationMs", maxDurationMs, budget.snapshot().elapsedMs));
          }, maxDurationMs);
    let seq = 0;
    const runSpan = startTraceSpan(
      this.tracer,
      "may.run",
      omitUndefined({
        parent: parentTraceContext,
        attributes: {
          ...this.traceAttributes,
          ...(runTraceAttributes ?? {}),
          "may.run.id": runId,
          "may.run.continuation": input === undefined,
          ...(this.maxSteps === null ? {} : { "may.run.max_steps": this.maxSteps }),
        },
      }),
    );

    const onExternalAbort = () => controller.abort(externalSignal?.reason);
    if (externalSignal?.aborted) {
      onExternalAbort();
    } else {
      externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
    }

    const emit = (payload: MayEventPayload): void => {
      events.push({
        ...payload,
        runId,
        seq: ++seq,
        timestamp: Date.now(),
      });
    };

    let checkpointFailure: RunCheckpointError | undefined;
    const durableCheckpoint: RunCheckpoint | undefined =
      checkpoint === undefined
        ? undefined
        : async (event) => {
            if (checkpointFailure !== undefined) throw checkpointFailure;
            try {
              await checkpoint(event);
            } catch (error) {
              checkpointFailure ??= new RunCheckpointError(error);
              controller.abort(checkpointFailure);
              throw checkpointFailure;
            }
          };

    const result = this.execute({
      maxServerToolContinuations,
      tools,
      scope,
      runId,
      input,
      signal: controller.signal,
      emit,
      runTraceContext: runSpan?.context,
      checkpoint: durableCheckpoint,
      budget,
      shouldYield,
      stepInputSource,
      abortPending: (reason) => controller.abort(reason),
      recordRequest,
    })
      .then(
        (value) => {
          endTraceSpan(runSpan, {
            status: "ok",
            attributes: {
              "may.run.steps": value.steps,
              "may.run.model_calls": value.modelCalls,
              "may.run.tool_calls": value.toolCalls,
              ...usageTraceAttributes(value.usage),
            },
          });
          return value;
        },
        async (error: unknown) => {
          const snapshot = budget.snapshot();
          endTraceSpan(runSpan, {
            status: controller.signal.aborted || error instanceof RunCancelledError ? "cancelled" : "error",
            error: traceError(error),
            attributes: omitUndefined({
              "may.run.model_calls": snapshot.modelCalls,
              "may.run.tool_calls": snapshot.toolCalls,
              "may.run.steps": snapshot.steps,
              "may.run.total_tokens": snapshot.totalTokens,
              "may.run.usage_complete": snapshot.usageComplete,
              "may.run.cost_usd": snapshot.costUsd,
              "may.run.cost_complete": snapshot.costComplete === true,
              "may.run.cost_kind": snapshot.costKind,
            }),
          });
          try {
            await this.observe(
              runtimeHooks.runFailed,
              { error: serializeError(error) },
              { runId, signal: controller.signal },
            );
          } catch (observerError) {
            throw new AggregateError([error, observerError], "Run and failure Hook both failed", { cause: error });
          }
          throw error;
        },
      )
      .finally(() => {
        if (timer !== undefined) clearTimeout(timer);
        this.activeRuns -= 1;
        externalSignal?.removeEventListener("abort", onExternalAbort);
        events.close();
      });

    // Avoid an unhandled-rejection warning when a caller only consumes events.
    void result.catch(() => undefined);

    return omitUndefined({
      id: runId,
      events,
      result,
      traceContext: runSpan?.context,
      cancel: (reason?: string) => controller.abort(reason),
    });
  }

  private async execute(run: RunExecution): Promise<RunResult> {
    const { runId, input, signal, emit, runTraceContext, checkpoint, budget, shouldYield } = run;
    const requireReconciliation = () => {
      this.unsafeToReuse = true;
    };
    const yieldRun = async (step: number, result: RunResult): Promise<RunResult> => {
      result.finishReason = "yielded";
      await checkpoint?.({ type: "run.yielded", runId, result });
      await this.observe(runtimeHooks.runEnded, result, { runId, step, signal });
      emit({ type: "run.yielded", result });
      return result;
    };
    const runUsage: RunUsage = { aggregate: undefined };
    let serverToolContinuations = 0;
    let modelCalls = 0;
    let toolCalls = 0;
    let pendingTools: PendingTools | undefined;
    try {
      if (signal.aborted)
        emit(input === undefined ? { type: "run.started", continuation: true } : { type: "run.started" });
      throwIfAborted(signal);
      if (input !== undefined) {
        await traceOperation(
          this.tracer,
          "may.context.append",
          runTraceContext,
          {
            "may.context.phase": "input",
            "may.context.message_count": 1,
          },
          signal,
          () => this.context.append([input], { runId }),
        );
      }

      await this.observe(runtimeHooks.runBefore, { continuation: input === undefined }, { runId, signal });
      throwIfAborted(signal);
      await checkpoint?.({ type: "run.started", runId, ...(input === undefined ? { continuation: true } : {}) });
      emit(input === undefined ? { type: "run.started", continuation: true } : { type: "run.started" });
      await this.observe(runtimeHooks.runStarted, { continuation: input === undefined }, { runId, signal });

      for (let step = 1; this.maxSteps === null || step <= this.maxSteps; step++) {
        throwIfAborted(signal);
        budget.startModel(step);
        await this.observe(runtimeHooks.stepBefore, { step }, { runId, step, signal });
        emit({ type: "step.started", step });

        const { message, usage, contextMessageCount } = await this.modelExecution.execute(run, step, runUsage);
        modelCalls += 1;

        throwIfAborted(signal);
        await traceOperation(
          this.tracer,
          "may.context.append",
          runTraceContext,
          {
            "may.step": step,
            "may.context.phase": "assistant",
            "may.context.message_count": 1,
          },
          signal,
          () => this.context.append([message], { runId, step }),
        );
        await checkpoint?.(
          omitUndefined({ type: "model.completed", runId, step, message, contextMessageCount, usage }),
        );
        emit(omitUndefined({ type: "model.completed", step, message, contextMessageCount, usage }));
        const calls = message.toolCalls ?? [];
        const toolBatch: PendingTools | undefined =
          calls.length > 0 ? { step, calls, outcomes: [], executions: [] } : undefined;
        pendingTools = toolBatch;
        await this.observe(runtimeHooks.modelAfter, { message }, { runId, step, signal });
        if (toolBatch === undefined) {
          emit({ type: "step.completed", step });
          await this.observe(runtimeHooks.stepCompleted, { step }, { runId, step, signal });

          const result = createRunResult(runId, step, modelCalls, toolCalls, message, runUsage.aggregate);
          result.budget = budget.snapshot();
          if (shouldYield?.() === true) return await yieldRun(step, result);
          if (message.continuation === "server-tool-pause") {
            serverToolContinuations += 1;
            if (serverToolContinuations > run.maxServerToolContinuations)
              throw new ServerToolContinuationLimitError(serverToolContinuations);
            continue;
          }
          serverToolContinuations = 0;
          if (await receiveStepInput(this.context, run, step, requireReconciliation)) continue;
          const settlement = await this.transform(
            runtimeHooks.runBeforeEnd,
            { result, continueMessages: [] },
            { runId, step, signal },
          );
          if (!jsonEqual(settlement.result, result))
            throw new ModelProtocolError("Run settlement cannot change the completed result");
          throwIfAborted(signal);
          budget.checkTime();
          if (shouldYield?.() === true) return await yieldRun(step, result);
          if (settlement.continueMessages.length > 0) {
            if (settlement.reason === undefined) throw new ModelProtocolError("Continuation reason is required");
            const generated = {
              type: "input.generated" as const,
              runId,
              step,
              messages: [...settlement.continueMessages],
              reason: settlement.reason,
            };
            await checkpoint?.(generated);
            try {
              await this.context.append(generated.messages, { runId, step });
            } catch (error) {
              this.unsafeToReuse = true;
              throw new RunCheckpointError(error);
            }
            emit(generated);
            continue;
          }
          await this.observe(runtimeHooks.runEnded, result, { runId, step, signal });
          emit({ type: "run.completed", result });
          return result;
        }

        serverToolContinuations = 0;
        budget.reserveTools(calls.length);
        toolCalls += calls.length;
        const fatal = await this.toolRunner.runBatch(this.context, run, toolBatch, (outcome) => {
          if (outcome.usage !== undefined) {
            const toolUsage = { inputTokens: 0, outputTokens: 0, ...outcome.usage };
            runUsage.aggregate = mergeUsage(runUsage.aggregate, toolUsage);
            budget.recordUsage(toolUsage);
          }
        });
        pendingTools = undefined;
        throwIfAborted(signal);
        if (fatal !== undefined) throw fatal;

        emit({ type: "step.completed", step });
        await this.observe(runtimeHooks.stepCompleted, { step }, { runId, step, signal });
        if (shouldYield?.() === true) {
          budget.checkTime();
          const result = createRunResult(runId, step, modelCalls, toolCalls, message, runUsage.aggregate);
          result.budget = budget.snapshot();
          return await yieldRun(step, result);
        }
        if (!message.serverToolCalls?.some((call) => call.status === "pending"))
          await receiveStepInput(this.context, run, step, requireReconciliation);
      }

      if (budget.limits.maxSteps !== undefined && budget.limits.maxSteps <= this.maxSteps)
        throw new RunBudgetExceededError("steps", budget.limits.maxSteps, this.maxSteps + 1);
      throw new MaxStepsExceededError(this.maxSteps);
    } catch (error) {
      return failRun(run, this.context, pendingTools, this.toolSettleTimeoutMs, requireReconciliation, error);
    }
  }

  /** Append trusted host context while idle, without invoking a model. */
  async appendMessages(messages: Message[]): Promise<void> {
    if (this.unsafeToReuse) throw new RunCheckpointError(new Error("Runtime requires reconciliation"));
    if (this.activeRuns > 0) throw new ConcurrentRunError();
    await this.context.append(messages);
  }
}

function createRunId(): string {
  return `run_${randomUUID()}`;
}

function createRunResult(
  runId: string,
  steps: number,
  modelCalls: number,
  toolCalls: number,
  message: AssistantMessage,
  usage: Usage | undefined,
): RunResult {
  const result: RunResult = {
    runId,
    steps,
    modelCalls,
    toolCalls,
    message,
  };
  if (usage !== undefined) result.usage = usage;
  return result;
}

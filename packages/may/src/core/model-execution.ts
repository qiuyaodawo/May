import { RunBudgetExceededError, type RunBudgetMeter } from "./budget.js";
import type { Context, ContextSnapshot } from "./context.js";
import { ModelProtocolError, ModelResponseValidationError } from "./errors.js";
import { serializeError, type MayEventPayload } from "./events.js";
import { runtimeHooks, type HookContext, type HookDefinition } from "./hooks.js";
import type { Model, ModelRequest, ModelResponseFormat } from "./model.js";
import { createModelRequest, consumeModel, type ModelAttemptProgress } from "./model-step.js";
import { omitUndefined } from "./omit-undefined.js";
import { recoverModelOverflow } from "./overflow-recovery.js";
import type { UsageCost } from "./pricing.js";
import type { ModelRequestSink } from "./request-recording.js";
import { throwIfAborted } from "./run-recovery.js";
import {
  costTraceAttributes,
  endOperationSpan,
  modelConfigurationTraceAttributes,
  usageTraceAttributes,
} from "./run-tracing.js";
import type { MayOptions } from "./runtime.js";
import type { ToolRegistry } from "./tool-registry.js";
import {
  endTraceSpan,
  setTraceAttributes,
  startTraceSpan,
  type TraceContext,
  type TraceSpan,
  type Tracer,
} from "./tracing.js";
import type { AssistantMessage, Usage } from "./types.js";
import { aggregateUsage as mergeUsage } from "./usage-totals.js";

interface ModelRun {
  readonly tools: ToolRegistry;
  readonly runId: string;
  readonly signal: AbortSignal;
  readonly emit: (event: MayEventPayload) => void;
  readonly runTraceContext: TraceContext | undefined;
  readonly budget: RunBudgetMeter;
  readonly recordRequest: ModelRequestSink | undefined;
}

export interface RunUsage {
  aggregate: Usage | undefined;
}

export class ModelExecution {
  constructor(
    private readonly model: Model,
    private readonly maxSteps: number | null,
    private readonly responseFormat: ModelResponseFormat | undefined,
    private readonly context: Context,
    private readonly recoverContextOverflow: MayOptions["recoverContextOverflow"],
    private readonly tracer: Tracer | undefined,
    private readonly transform: <T>(hook: HookDefinition<T>, value: T, context: HookContext) => Promise<T>,
    private readonly observe: <T>(hook: HookDefinition<T>, value: T, context: HookContext) => Promise<void>,
    private readonly requireReconciliation: () => void,
  ) {}

  async execute(
    run: ModelRun,
    step: number,
    usage: RunUsage,
  ): Promise<{ message: AssistantMessage; usage: Usage | undefined; contextMessageCount: number }> {
    const { tools, runId, signal, emit, runTraceContext, budget, recordRequest } = run;
    const snapshotSpan = startTraceSpan(
      this.tracer,
      "may.context.snapshot",
      omitUndefined({
        parent: runTraceContext,
        attributes: { "may.step": step },
      }),
    );
    let snapshot: ContextSnapshot;
    let contextMessageCount: number;
    try {
      await this.observe(runtimeHooks.contextBefore, { step }, { runId, step, signal });
      snapshot = await this.context.snapshot({
        runId,
        step,
        signal,
      });
      contextMessageCount = snapshot.messages.length;
      snapshot = await this.transform(runtimeHooks.contextAfter, snapshot, { runId, step, signal });
      endTraceSpan(snapshotSpan, {
        status: "ok",
        attributes: {
          "may.context.message_count": snapshot.messages.length,
          "may.context.has_instructions": Boolean(snapshot.instructions),
        },
      });
    } catch (error) {
      endOperationSpan(snapshotSpan, error, signal);
      throw error;
    }
    const prepare = (current: ContextSnapshot) =>
      this.prepareModelRequest(current, tools, { runId, step, signal, budget: budget.progress(this.maxSteps) });
    let request = await prepare(snapshot);
    throwIfAborted(signal);

    emit({ type: "model.started", step });
    const modelCallId = `${runId}:model:${step}`;
    const modelSpan = startTraceSpan(
      this.tracer,
      "may.model.call",
      omitUndefined({
        parent: runTraceContext,
        attributes: {
          "may.step": step,
          "may.model.call_id": modelCallId,
          ...modelConfigurationTraceAttributes(this.model),
          "may.model.message_count": request.messages.length,
          "may.model.tool_definition_count": request.tools.length,
        },
      }),
    );
    let modelResponse: { message: AssistantMessage; usage?: Usage; cost?: UsageCost };
    let responseUsage: Usage | undefined;
    let accounted = false;
    try {
      const recovery = this.recoverContextOverflow;
      let originalMessageBytes: number | undefined;
      const progress = { attempts: 0, retryWaitMs: 0 };
      modelResponse = await recoverModelOverflow(
        (emitAttempt) =>
          this.consumeModel(request, signal, runId, step, modelCallId, emitAttempt, modelSpan, recordRequest, progress),
        recovery === undefined
          ? undefined
          : async (ratio) => {
              originalMessageBytes ??= snapshot.messages.reduce(
                (size, message) => size + Buffer.byteLength(JSON.stringify(message)),
                0,
              );
              if (!(await recovery(ratio, { runId, step, signal, originalMessageBytes }))) return false;
              await this.observe(runtimeHooks.contextBefore, { step }, { runId, step, signal });
              const current = await this.context.snapshot({ runId, step, signal, skipAutomaticCompaction: true });
              contextMessageCount = current.messages.length;
              const updated = await this.transform(runtimeHooks.contextAfter, current, { runId, step, signal });
              request = await prepare(updated);
              return true;
            },
        emit,
        signal,
      );
      responseUsage = modelResponse.usage;
      usage.aggregate = mergeUsage(usage.aggregate, responseUsage);
      accounted = true;
      budget.recordUsage(responseUsage, modelResponse.cost, this.model.tokenPrices);
      if (!budget.snapshot().usageComplete && usage.aggregate !== undefined) {
        usage.aggregate = {
          ...usage.aggregate,
          completeness: { status: "partial", reason: "one-or-more-responses-have-incomplete-usage" },
        };
      }
      const modelCost = budget.snapshot().latestCost;
      endTraceSpan(modelSpan, {
        status: "ok",
        attributes: {
          "may.model.tool_call_count": modelResponse.message.toolCalls?.length ?? 0,
          ...usageTraceAttributes(modelResponse.usage, "may.model"),
          ...(modelCost === undefined ? {} : costTraceAttributes(modelCost)),
          ...modelConfigurationTraceAttributes(this.model),
        },
      });
    } catch (error) {
      let failure = error;
      if (!accounted && error instanceof ModelResponseValidationError) {
        responseUsage = error.usage;
        usage.aggregate = mergeUsage(usage.aggregate, responseUsage);
        accounted = true;
        try {
          budget.recordUsage(responseUsage, error.cost, this.model.tokenPrices);
        } catch (accountingError) {
          const latestCost = budget.snapshot().latestCost;
          failure = new ModelResponseValidationError(
            error.message,
            omitUndefined({
              usage: responseUsage,
              cost: latestCost,
              cause: new AggregateError([error, accountingError], "Model validation and accounting failed", {
                cause: error,
              }),
            }),
          );
          if (accountingError instanceof RunBudgetExceededError)
            emit({
              type: "run.budget.exceeded",
              dimension: accountingError.dimension,
              limit: accountingError.limit,
              consumed: accountingError.consumed,
              budget: budget.snapshot(),
            });
        }
      }
      if (accounted) {
        const snapshot = budget.snapshot();
        setTraceAttributes(modelSpan, {
          ...usageTraceAttributes(responseUsage, "may.model"),
          ...(snapshot.latestCost === undefined
            ? { "may.model.cost_complete": false }
            : costTraceAttributes(snapshot.latestCost)),
        });
      }
      endOperationSpan(modelSpan, failure, signal);
      await this.observe(runtimeHooks.modelFailed, { error: serializeError(failure) }, { runId, step, signal });
      throw failure;
    }
    return { message: modelResponse.message, usage: modelResponse.usage, contextMessageCount };
  }

  private async prepareModelRequest(
    snapshot: ContextSnapshot,
    tools: ToolRegistry,
    hookContext: HookContext,
  ): Promise<ModelRequest> {
    const request = await this.transform(
      runtimeHooks.modelBefore,
      createModelRequest(snapshot, tools, this.responseFormat),
      hookContext,
    );
    for (const definition of request.tools) {
      if (!tools.get(definition.name)) {
        throw new ModelProtocolError(`Hook requested an unavailable tool: ${definition.name}`);
      }
    }
    return request;
  }

  private async consumeModel(
    request: ModelRequest,
    signal: AbortSignal,
    runId: string,
    step: number,
    modelCallId: string,
    emit: (event: MayEventPayload) => void,
    modelSpan: TraceSpan | undefined,
    recordRequest: ModelRequestSink | undefined,
    progress: ModelAttemptProgress,
  ): Promise<{ message: AssistantMessage; usage?: Usage; cost?: UsageCost }> {
    return consumeModel(
      {
        model: this.model,
        tracer: this.tracer,
        observe: (hook, value, context) => this.observe(hook, value, context),
        requireReconciliation: this.requireReconciliation,
      },
      request,
      signal,
      runId,
      step,
      modelCallId,
      emit,
      modelSpan,
      recordRequest,
      progress,
    );
  }
}

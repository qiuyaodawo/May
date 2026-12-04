import type { Context } from "./context.js";
import {
  FatalToolExecutionError,
  MayError,
  RunCancelledError,
  ToolHookDeniedError,
  ToolNotFoundError,
  ToolSchedulerError,
  ToolUsageError,
} from "./errors.js";
import { serializeError, type MayEventPayload } from "./events.js";
import { runtimeHooks, type HookContext, type HookDefinition } from "./hooks.js";
import { jsonEqual } from "./json-equal.js";
import { omitUndefined } from "./omit-undefined.js";
import { throwIfAborted, type PendingTools } from "./run-recovery.js";
import { endOperationSpan, traceOperation } from "./run-tracing.js";
import type { RunCheckpoint } from "./runtime.js";
import { freezeToolInput, type ToolExecutor, type ToolProgressUpdate, type ToolScheduler } from "./tool.js";
import {
  createSkippedToolOutcome,
  emitToolOutcomes,
  emitToolProgress,
  type FailedToolExecution,
  type ToolExecutionOutcome,
} from "./tool-outcomes.js";
import type { ToolRegistry } from "./tool-registry.js";
import { endTraceSpan, startTraceSpan, traceError, type TraceContext, type Tracer } from "./tracing.js";
import type { ContentPart, ToolCall, Usage } from "./types.js";
import { resolveUsageTotals } from "./usage-totals.js";

export class ToolRunner {
  constructor(
    private readonly toolExecutor: ToolExecutor,
    private readonly toolScheduler: ToolScheduler,
    private readonly tracer: Tracer | undefined,
    private readonly transform: <T>(hook: HookDefinition<T>, value: T, context: HookContext) => Promise<T>,
    private readonly observe: <T>(hook: HookDefinition<T>, value: T, context: HookContext) => Promise<void>,
  ) {}

  async runBatch(
    context: Context,
    run: {
      tools: ToolRegistry;
      scope: Readonly<Record<string, string>>;
      runId: string;
      signal: AbortSignal;
      emit: (event: MayEventPayload) => void;
      checkpoint: RunCheckpoint | undefined;
      runTraceContext: TraceContext | undefined;
    },
    toolBatch: PendingTools,
    recordUsage: (outcome: ToolExecutionOutcome) => void,
  ): Promise<FatalToolExecutionError | undefined> {
    const { runId, signal, emit, runTraceContext } = run;
    const { calls, step } = toolBatch;
    const batchSpan = startTraceSpan(
      this.tracer,
      "may.tools.batch",
      omitUndefined({
        parent: runTraceContext,
        attributes: {
          "may.step": step,
          "may.tool.call_count": calls.length,
        },
      }),
    );
    let outcomes: readonly ToolExecutionOutcome[];
    try {
      outcomes = await this.scheduleTools(
        run.tools,
        run.scope,
        runId,
        signal,
        emit,
        toolBatch,
        batchSpan?.context,
        run.checkpoint,
        recordUsage,
      );
      const failedCount = outcomes.filter((outcome) => outcome.type === "failed").length;
      endTraceSpan(batchSpan, {
        status: failedCount === 0 ? "ok" : "error",
        attributes: {
          "may.tool.completed_count": outcomes.length - failedCount,
          "may.tool.failed_count": failedCount,
        },
      });
    } catch (error) {
      endOperationSpan(batchSpan, error, signal);
      throw error;
    }
    let fatal: FatalToolExecutionError | undefined;
    await traceOperation(
      this.tracer,
      "may.context.append",
      runTraceContext,
      {
        "may.step": step,
        "may.context.phase": "tool_results",
        "may.context.message_count": outcomes.length,
      },
      signal,
      () => {
        toolBatch.appendAttempted = true;
        return context.append(
          outcomes.map((outcome) => outcome.message),
          { runId, step },
        );
      },
    );
    emitToolOutcomes(step, outcomes, emit);
    for (const outcome of outcomes) {
      fatal ??= outcome.fatal;
    }
    return fatal;
  }

  private async scheduleTools(
    tools: ToolRegistry,
    scope: Readonly<Record<string, string>>,
    runId: string,
    signal: AbortSignal,
    emit: (event: MayEventPayload) => void,
    pending: PendingTools,
    batchTraceContext: TraceContext | undefined,
    checkpoint: RunCheckpoint | undefined,
    recordUsage: (outcome: ToolExecutionOutcome) => void,
  ): Promise<readonly ToolExecutionOutcome[]> {
    const { calls, step } = pending;
    const operations = calls.map((call, index) => {
      let execution: Promise<ToolExecutionOutcome> | undefined;
      return {
        call,
        tool: tools.get(call.name),
        execute: () => {
          signal.throwIfAborted();
          execution ??= this.executeTool(
            tools,
            scope,
            runId,
            step,
            call,
            signal,
            emit,
            batchTraceContext,
            checkpoint,
          ).then(async (outcome) => {
            if (pending.closed) return outcome;
            pending.outcomes[index] = outcome;
            await checkpoint?.(
              outcome.type === "completed"
                ? {
                    type: "tool.completed",
                    runId,
                    step,
                    call,
                    output: outcome.output,
                    content: outcome.message.content,
                    ...(outcome.usage === undefined ? {} : { usage: outcome.usage }),
                  }
                : {
                    type: "tool.failed",
                    runId,
                    step,
                    call,
                    error: outcome.error,
                    ...(outcome.usage === undefined ? {} : { usage: outcome.usage }),
                  },
            );
            recordUsage(outcome);
            if (outcome.type === "completed" && outcome.fatal === undefined) {
              await this.observe(
                runtimeHooks.toolAfter,
                { call, output: outcome.output, content: outcome.message.content },
                { runId, step, signal },
              );
            }
            return outcome;
          });
          pending.executions[index] = execution;
          return execution;
        },
        isTerminal: (outcome: ToolExecutionOutcome) => outcome.fatal !== undefined,
      };
    });
    const outcomes = await abortable(this.toolScheduler.schedule(operations, { runId, step, signal }), signal);
    if (outcomes.length > calls.length) {
      throw new ToolSchedulerError(`Tool scheduler returned ${outcomes.length} results for ${calls.length} calls`);
    }
    for (let index = 0; index < outcomes.length; index++) {
      if (outcomes[index]?.call !== calls[index]) {
        throw new ToolSchedulerError("Tool scheduler must return results in call order");
      }
    }
    if (outcomes.length === calls.length) return outcomes;

    const terminal = outcomes.at(-1);
    if (terminal?.fatal === undefined) {
      throw new ToolSchedulerError(`Tool scheduler returned ${outcomes.length} results for ${calls.length} calls`);
    }

    const fatal = terminal.fatal;
    return [...outcomes, ...calls.slice(outcomes.length).map((call) => createSkippedToolOutcome(call, fatal))];
  }

  private async executeTool(
    tools: ToolRegistry,
    scope: Readonly<Record<string, string>>,
    runId: string,
    step: number,
    call: ToolCall,
    signal: AbortSignal,
    emit: (event: MayEventPayload) => void,
    parentTraceContext: TraceContext | undefined,
    checkpoint: RunCheckpoint | undefined,
  ): Promise<ToolExecutionOutcome> {
    throwIfAborted(signal);
    let active = true;
    let progressTail = Promise.resolve();
    let rawOutput: { readonly value: unknown; readonly content: ContentPart[] } | undefined;
    let outputUsage: Usage | undefined;
    const toolSpan = startTraceSpan(
      this.tracer,
      "may.tool.call",
      omitUndefined({
        parent: parentTraceContext,
        attributes: {
          "may.step": step,
          "may.tool.name": call.name,
          "may.tool.call_id": call.id,
        },
      }),
    );

    try {
      const originalInput = structuredClone(call.input);
      const originalRawInput = call.rawInput;
      const prepared = await this.transform(
        runtimeHooks.toolBefore,
        { call, input: call.input, tools: tools.definitions() },
        { runId, step, signal },
      );
      if (prepared.call.id !== call.id || prepared.call.name !== call.name)
        throw new FatalToolExecutionError("Tool Hook cannot change call identity");
      if (prepared.denyReason !== undefined) throw new ToolHookDeniedError(prepared.denyReason);
      throwIfAborted(signal);
      const tool = tools.get(prepared.toolName ?? call.name);
      if (!tool) throw new ToolNotFoundError(prepared.toolName ?? call.name);
      const parsedInput = tool.parse ? await tool.parse(prepared.input) : prepared.input;
      throwIfAborted(signal);
      const input = freezeToolInput(parsedInput);
      await checkpoint?.({ type: "tool.started", runId, step, call, input });
      throwIfAborted(signal);
      emit({ type: "tool.started", step, call, input });
      const output = await this.toolExecutor.execute(
        Object.freeze({
          tool,
          input,
          context: omitUndefined({
            scope,
            runId,
            step,
            toolCallId: call.id,
            rawInput: jsonEqual(prepared.input, originalInput) ? originalRawInput : undefined,
            idempotencyKey: `${runId}:${step}:${call.id}`,
            signal,
            traceContext: toolSpan?.context,
            report: (update: ToolProgressUpdate) => {
              if (!active || signal.aborted) return;
              emitToolProgress(step, call, update, emit);
              const savedUpdate = structuredClone(update);
              progressTail = progressTail.then(() =>
                this.observe(runtimeHooks.toolProgress, { call, update: savedUpdate }, { runId, step, signal }),
              );
              void progressTail.catch(() => undefined);
            },
          }),
        }),
      );

      const reportedUsage = tool.usage?.(output);
      if (reportedUsage !== undefined) {
        resolveUsageTotals(reportedUsage);
        outputUsage = structuredClone(reportedUsage);
      }
      const originalContent: ContentPart[] = tool.resultContent?.(output) ?? [{ type: "json", value: output }];
      rawOutput = { value: output, content: originalContent };
      await progressTail;
      const projected = await this.transform(
        runtimeHooks.toolResult,
        { call, content: originalContent },
        { runId, step, signal },
      );
      if (projected.call.id !== call.id || projected.call.name !== call.name)
        throw new FatalToolExecutionError("Tool result Hook cannot change call identity");
      const content = [...projected.content];
      rawOutput = { value: output, content };
      endTraceSpan(toolSpan, { status: "ok" });
      return {
        type: "completed",
        call,
        output,
        ...(outputUsage === undefined ? {} : { usage: outputUsage }),
        message: {
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content,
        },
      };
    } catch (error) {
      if (rawOutput !== undefined) {
        endTraceSpan(toolSpan, { status: "error", error: traceError(error) });
        return {
          type: "completed",
          call,
          output: rawOutput.value,
          ...(outputUsage === undefined ? {} : { usage: outputUsage }),
          message: { role: "tool", toolCallId: call.id, name: call.name, content: rawOutput.content },
          fatal:
            error instanceof FatalToolExecutionError
              ? error
              : new FatalToolExecutionError(error instanceof Error ? error.message : String(error)),
        };
      }
      if (signal.aborted || error instanceof RunCancelledError) {
        endOperationSpan(toolSpan, error, signal);
        throw error;
      }

      const serialized = serializeError(error);
      const usage =
        error instanceof ToolUsageError ? error.usage : error instanceof MayError ? error.toolUsage : undefined;
      await this.observe(runtimeHooks.toolFailed, { call, error: serialized }, { runId, step, signal });
      endTraceSpan(toolSpan, {
        status: "error",
        error: traceError(error),
      });
      const outcome: FailedToolExecution = {
        type: "failed",
        call,
        error: serialized,
        ...(usage === undefined ? {} : { usage: structuredClone(usage) }),
        message: {
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          isError: true,
          content: [{ type: "json", value: serialized }],
        },
      };
      if (error instanceof FatalToolExecutionError) outcome.fatal = error;
      return outcome;
    } finally {
      active = false;
    }
  }
}

function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new RunCancelledError());
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

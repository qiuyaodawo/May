import {
  correlationTraceAttributes,
  endTraceSpan,
  omitUndefined,
  startTraceSpan,
  traceError,
  type TelemetryCorrelation,
  type Tracer,
} from "@sortedyuan/may/core";
import { TaskRejectedError, type ExecutionRecord, type TaskDispatcher } from "./types.js";
import { cloneJson, validateId } from "./validation.js";

type DispatchOutcome = { status: "failed"; detail: string } | { status: "submitted"; taskId: string };

interface DispatchQueueOptions {
  readonly maxConcurrentSubmissions: number;
  readonly dispatcher: TaskDispatcher;
  readonly telemetry: TelemetryCorrelation | undefined;
  readonly tracer: Tracer | undefined;
  claim(id: string): Promise<{ record: ExecutionRecord; submit: boolean }>;
  finish(record: ExecutionRecord, outcome: DispatchOutcome): Promise<ExecutionRecord>;
  stop(): void;
}

export class DispatchQueue {
  private readonly reserved = new Set<string>();
  private readonly slotWaiters: Array<() => void> = [];
  private submissionCount = 0;

  constructor(private readonly options: DispatchQueueOptions) {}

  canReserve(record: ExecutionRecord): boolean {
    return (record.status === "pending" || record.status === "dispatching") && !this.reserved.has(record.id);
  }

  reserve(ids: readonly string[]): void {
    for (const id of ids) this.reserved.add(id);
  }

  async dispatch(ids: readonly string[]): Promise<ExecutionRecord[]> {
    const outcomes = await Promise.allSettled(ids.map((id) => this.submitRecord(id)));
    const errors = outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome] : []));
    const firstError = errors[0];
    if (errors.length > 1)
      throw new AggregateError(
        errors.map((error) => error.reason),
        "Scheduler submissions failed",
      );
    if (firstError !== undefined) throw firstError.reason;
    return outcomes.flatMap((outcome) => (outcome.status === "fulfilled" ? [outcome.value] : []));
  }

  private async submitRecord(id: string): Promise<ExecutionRecord> {
    await this.acquireSlot();
    try {
      const { dispatcher, telemetry, tracer } = this.options;
      const { record, submit } = await this.options.claim(id);
      if (!submit) return record;
      const correlation: TelemetryCorrelation = { ...telemetry, version: 1, schedulerExecutionId: id };
      const span = startTraceSpan(tracer, "may.scheduler.submit", {
        ...omitUndefined({ parent: correlation.parent }),
        attributes: {
          ...correlationTraceAttributes(correlation),
          "may.scheduler.job_id": record.job.id,
          "may.scheduler.job_revision": record.job.revision,
        },
      });
      let taskId: string;
      try {
        const result = await dispatcher.submit(
          cloneJson({
            executionId: id,
            handler: record.job.task.handler,
            payload: record.job.task.payload,
            ...(tracer === undefined && telemetry === undefined
              ? {}
              : { telemetry: { ...correlation, ...omitUndefined({ parent: span?.context }) } }),
            ...omitUndefined({ scheduledAt: record.scheduledAt, event: record.event }),
          }),
        );
        validateId(result.taskId);
        taskId = result.taskId;
        endTraceSpan(span, { status: "ok", attributes: { "may.task.id": taskId } });
      } catch (error) {
        endTraceSpan(span, { status: "error", error: traceError(error) });
        if (!(error instanceof TaskRejectedError)) {
          this.options.stop();
          throw error;
        }
        return this.options.finish(record, { status: "failed", detail: error.message });
      }
      return await this.options.finish(record, { status: "submitted", taskId });
    } finally {
      this.reserved.delete(id);
      this.releaseSlot();
    }
  }

  private async acquireSlot(): Promise<void> {
    if (this.submissionCount < this.options.maxConcurrentSubmissions) {
      this.submissionCount++;
      return;
    }
    await new Promise<void>((resolve) => {
      this.slotWaiters.push(resolve);
    });
  }

  private releaseSlot(): void {
    const next = this.slotWaiters.shift();
    if (next !== undefined) next();
    else this.submissionCount--;
  }
}

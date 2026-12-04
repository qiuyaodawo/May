import {
  AsyncEventQueue,
  AsyncStateSerializer,
  isStreamingMayEvent,
  omitUndefined,
  userMessage,
  type AgentRuntime,
  type MayEvent,
  type ModelRequestSink,
  type RunCheckpointEvent,
  type RunHandle,
  type RunOptions,
  type UserMessage,
} from "../core/index.js";
import type { SessionEvent, SessionEventPayload } from "./events.js";
import { toSessionEvent } from "./run-observer.js";
import type { SessionRuntimeLifecycle } from "./runtime-lifecycle.js";
import type { SessionSteeringQueue } from "./steering.js";
import type { SessionContinueOptions, SessionSubmitOptions } from "./types.js";

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
  readonly reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve: Deferred<T>["resolve"] = () => {};
  let reject: Deferred<T>["reject"] = () => {};
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

type BarrierEvent = "step.started" | "model.completed";
type BarrierState = Record<BarrierEvent, Map<number, Deferred<void> | true>>;

interface RunCoordinatorOptions {
  readonly id: string;
  readonly lifecycle: SessionRuntimeLifecycle;
  readonly steering: SessionSteeringQueue;
  readonly history: () => Promise<readonly SessionEvent[]>;
  readonly record: (event: SessionEventPayload, timestamp?: number) => Promise<void>;
  readonly saveBranchPosition: ((runId: string) => Promise<void>) | undefined;
  readonly assertRecovered: () => void;
  readonly persistenceFailed: () => boolean;
  readonly failPersistence: () => void;
  readonly recordModelRequest: ModelRequestSink | undefined;
}

export class SessionRunCoordinator {
  private readonly operations = new AsyncStateSerializer();
  private readonly observations = new Map<string, BarrierState>();
  private readonly finishedObservationErrors = new Map<string, unknown>();
  private readonly checkpointed = new Map<string, Set<string>>();
  private readonly submittedInputIds = new Set<string>();
  private activeRun: RunHandle | undefined;
  private latestRunId: string | undefined;
  private pendingStarts = 0;
  private settlingRuns = 0;

  constructor(
    history: readonly SessionEvent[],
    private readonly options: RunCoordinatorOptions,
  ) {
    for (const event of history) {
      if (!event.type.startsWith("model.") && "runId" in event && typeof event.runId === "string")
        this.latestRunId = event.runId;
      if (event.type === "input.submitted" && event.inputId !== undefined) this.submittedInputIds.add(event.inputId);
    }
  }

  get activeRunId(): string | undefined {
    return this.activeRun?.id;
  }

  busy(includeQueued: boolean): boolean {
    return (
      this.activeRun !== undefined ||
      this.observations.size > 0 ||
      this.settlingRuns > 0 ||
      (includeQueued && this.pendingStarts > 0)
    );
  }

  hasSubmittedInput(id: string): boolean {
    return this.submittedInputIds.has(id);
  }

  serialize<T>(operation: () => Promise<T>): Promise<T> {
    return this.operations.run(operation);
  }

  submit(options: SessionSubmitOptions): Promise<RunHandle> {
    return this.enqueueRun(() => this.start(options));
  }

  continue(options: SessionContinueOptions): Promise<RunHandle> {
    return this.enqueueRun(() => this.startContinuation(options));
  }

  waitFor(event: BarrierEvent, runId: string, step: number): Promise<void> {
    const state = this.observations.get(runId);
    if (state === undefined) {
      return Promise.reject(this.finishedObservationErrors.get(runId) ?? new Error(`Run "${runId}" is not active`));
    }
    const barrier = state[event].get(step);
    if (barrier === true) return Promise.resolve();
    if (barrier !== undefined) return barrier.promise;
    const waiter = createDeferred<void>();
    state[event].set(step, waiter);
    return waiter.promise;
  }

  private get runtime(): AgentRuntime {
    return this.options.lifecycle.runtime;
  }

  private get steering(): SessionSteeringQueue {
    return this.options.steering;
  }

  private get id(): string {
    return this.options.id;
  }

  private get recordModelRequest(): RunCoordinatorOptions["recordModelRequest"] {
    return this.options.recordModelRequest;
  }

  private assertRecovered(): void {
    this.options.assertRecovered();
  }

  private history(): Promise<readonly SessionEvent[]> {
    return this.options.history();
  }

  private record(event: SessionEventPayload, timestamp?: number): Promise<void> {
    return this.options.record(event, timestamp);
  }

  private enqueueRun(operation: () => RunHandle | Promise<RunHandle>): Promise<RunHandle> {
    this.options.lifecycle.assertRunCanStart();
    this.pendingStarts += 1;
    const started = createDeferred<RunHandle>();
    void this.operations
      .run(async () => {
        try {
          const run = await operation();
          started.resolve(run);
          return run.result;
        } catch (error) {
          started.reject(error);
          throw error;
        } finally {
          this.pendingStarts -= 1;
        }
      })
      .catch(() => undefined);
    return started.promise;
  }

  private async start(options: SessionSubmitOptions): Promise<RunHandle> {
    this.assertRecovered();
    if (options.inputId !== undefined) {
      if (options.inputId.length === 0 || options.inputId.length > 256)
        throw new TypeError("inputId must be a non-empty string of at most 256 characters");
      if ((await this.history()).some((event) => event.type === "input.submitted" && event.inputId === options.inputId))
        throw new Error(`Input already submitted: ${options.inputId}`);
      const steeringInput = this.steering.get(options.inputId);
      if (steeringInput !== undefined) {
        this.steering.idle(options.inputId);
        const message = typeof options.input === "string" ? userMessage(options.input) : options.input;
        if (JSON.stringify(message) !== JSON.stringify(steeringInput.message))
          throw new Error("Steering input content cannot change when starting execution");
      }
    }
    const runtimeOptions: RunOptions = {
      ...options,
      ...omitUndefined({ recordRequest: this.recordModelRequest }),
      checkpoint: (event) => this.checkpoint(event, options.checkpoint),
      stepInputSource: ({ runId, step, signal }) => this.steering.deliver(runId, step, signal),
      traceAttributes: {
        ...(options.traceAttributes ?? {}),
        "may.session.id": this.id,
      },
    };
    const input: UserMessage = typeof options.input === "string" ? userMessage(options.input) : options.input;
    if (options.signal?.aborted === true) {
      return this.wrapRun(this.runtime.run(runtimeOptions));
    }
    if (options.inputId !== undefined) this.submittedInputIds.add(options.inputId);
    try {
      await this.record(omitUndefined({ type: "input.submitted", message: input, inputId: options.inputId }));
    } catch (error) {
      if (options.inputId !== undefined) this.submittedInputIds.delete(options.inputId);
      throw error;
    }
    if (options.inputId !== undefined) {
      this.steering.submitted(options.inputId);
    }

    try {
      this.assertRecovered();
      return this.wrapRun(this.runAfterInputCommit(runtimeOptions));
    } catch (error) {
      this.options.failPersistence();
      throw error;
    }
  }

  private runAfterInputCommit(options: RunOptions): RunHandle {
    const externalSignal = options.signal;
    if (externalSignal === undefined) return this.runtime.run(options);

    // Once input.submitted is durable, let Core start its non-cancellable
    // context append before forwarding an abort that arrived during storage.
    // This keeps the live context and replay on the same side of the commit.
    const controller = new AbortController();
    const run = this.runtime.run({ ...options, signal: controller.signal });
    const forwardAbort = () => controller.abort(externalSignal.reason);
    if (externalSignal.aborted) {
      forwardAbort();
    } else {
      externalSignal.addEventListener("abort", forwardAbort, { once: true });
      const removeListener = () => externalSignal.removeEventListener("abort", forwardAbort);
      void run.result.then(removeListener, removeListener);
    }
    return run;
  }

  private async startContinuation(options: SessionContinueOptions): Promise<RunHandle> {
    this.assertRecovered();
    const { continuationId, ...runtimeOptions } = options;
    const recordingOptions = omitUndefined({ recordRequest: this.recordModelRequest });
    if (continuationId !== undefined) {
      if (continuationId.trim() === "" || continuationId.length > 256) {
        throw new TypeError("continuationId must be a nonempty string of at most 256 characters");
      }
      if (
        (await this.history()).some(
          (event) => event.type === "continuation.submitted" && event.continuationId === continuationId,
        )
      ) {
        throw new Error(`Continuation already submitted: ${continuationId}`);
      }
      await this.record({ type: "continuation.submitted", continuationId });
    }
    try {
      this.assertRecovered();
      return this.wrapRun(
        this.runtime.continue({
          ...runtimeOptions,
          ...recordingOptions,
          checkpoint: (event) => this.checkpoint(event, options.checkpoint, continuationId),
          stepInputSource: ({ runId, step, signal }) => this.steering.deliver(runId, step, signal),
          traceAttributes: {
            ...(options.traceAttributes ?? {}),
            "may.session.id": this.id,
            ...(this.latestRunId === undefined ? {} : { "may.run.resumed_from": this.latestRunId }),
          },
        }),
        continuationId,
      );
    } catch (error) {
      if (continuationId !== undefined) this.options.failPersistence();
      throw error;
    }
  }

  private wrapRun(run: RunHandle, continuationId?: string): RunHandle {
    this.latestRunId = run.id;
    this.activeRun = run;
    const completion = run.result.then(
      async (value) => {
        this.settlingRuns += 1;
        try {
          if (this.activeRun === run) this.activeRun = undefined;
          await this.options.lifecycle.persist();
          await this.steering.finish(run.id, "idle", value.finishReason === "yielded" ? "yielded" : "completed");
          return value;
        } finally {
          this.settlingRuns -= 1;
        }
      },
      async (error: unknown) => {
        this.settlingRuns += 1;
        try {
          if (this.activeRun === run) this.activeRun = undefined;
          if (!this.options.persistenceFailed()) {
            await this.options.lifecycle.persist();
            await this.steering.finish(run.id, "cancelled", error instanceof Error ? error.message : "Run failed");
          }
          throw error;
        } finally {
          this.settlingRuns -= 1;
        }
      },
    );
    void completion.catch(() => undefined);
    const events = new AsyncEventQueue<MayEvent>({
      maxBufferedValues: 1024,
      isDroppable: isStreamingMayEvent,
    });
    this.finishedObservationErrors.clear();
    const barriers: BarrierState = { "model.completed": new Map(), "step.started": new Map() };
    this.observations.set(run.id, barriers);
    const observation = this.observeRun(run, events, barriers, continuationId);
    const result = (async () => {
      try {
        await observation;
      } catch (error) {
        run.cancel("Session event persistence failed");
        await completion.catch(() => undefined);
        throw error;
      }
      const value = await completion;
      if (this.options.saveBranchPosition !== undefined) await this.options.saveBranchPosition(run.id);
      return value;
    })();

    void result.catch(() => undefined);

    return {
      id: run.id,
      events,
      result,
      ...omitUndefined({ traceContext: run.traceContext }),
      cancel: (reason?: string) => run.cancel(reason),
    };
  }

  private async observeRun(
    run: RunHandle,
    events: AsyncEventQueue<MayEvent>,
    observation: BarrierState,
    continuationId?: string,
  ): Promise<void> {
    let observationError: unknown;
    try {
      for await (const event of run.events) {
        if (event.type === "run.failed" && event.error.code === "RUN_CHECKPOINT_FAILED") this.options.failPersistence();
        const recorded = toSessionEvent(event);
        const payload =
          recorded?.type === "run.started" && continuationId !== undefined ? { ...recorded, continuationId } : recorded;
        if (payload !== undefined && !this.checkpointed.get(run.id)?.delete(checkpointKey(event))) {
          await this.record(payload, event.timestamp);
        }
        if (event.type === "model.completed" || event.type === "step.started") {
          const steps = observation[event.type];
          const barrier = steps.get(event.step);
          steps.set(event.step, true);
          if (barrier !== undefined && barrier !== true) barrier.resolve();
        }
        events.push(event);
      }
    } catch (error) {
      observationError = error;
      throw error;
    } finally {
      const terminalError =
        observationError ?? new Error(`Run "${run.id}" ended before the requested event was observed`);
      this.observations.delete(run.id);
      this.finishedObservationErrors.set(run.id, terminalError);
      for (const steps of Object.values(observation)) {
        for (const barrier of steps.values()) {
          if (barrier !== true) barrier.reject(terminalError);
        }
      }
      this.checkpointed.delete(run.id);
      events.close();
    }
  }

  private async checkpoint(
    event: RunCheckpointEvent,
    extra?: (event: RunCheckpointEvent) => Promise<void>,
    continuationId?: string,
  ): Promise<void> {
    const live = { ...event, timestamp: Date.now(), seq: 0 };
    const payload =
      event.type === "run.started"
        ? { ...event, checkpointVersion: 1 as const, ...omitUndefined({ continuationId }) }
        : toSessionEvent(live);
    if (payload !== undefined) {
      await this.record(payload, live.timestamp);
      const checkpoints = this.checkpointed.get(event.runId) ?? new Set<string>();
      checkpoints.add(checkpointKey(event));
      this.checkpointed.set(event.runId, checkpoints);
    }
    await extra?.(event);
  }
}

function checkpointKey(event: { type: string; step?: number; call?: { id: string } }): string {
  return `${event.type}:${event.step ?? ""}:${event.call === undefined ? "" : `+${event.call.id}`}`;
}

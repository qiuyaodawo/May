import { readRecordedModelRequests, type RecordedModelRequest } from "./requests.js";
import {
  AsyncStateSerializer,
  type AgentRuntime,
  DEFAULT_RUNTIME_DESCRIPTOR,
  validateRuntimeDescriptor,
  omitUndefined,
  type Message,
  type ModelRequestSink,
  type RunHandle,
  userMessage,
} from "../core/index.js";

import type {
  RecordablePermissionEvent,
  SessionContextCompaction,
  SessionEvent,
  SessionEventPayload,
  SessionToolPresentation,
  SessionRecovery,
  SessionForkOrigin,
  SessionSteerOptions,
  SessionSteeringInput,
} from "./events.js";
import { readSessionBranchPositions, type SessionBranchPosition } from "./branch.js";
import { SessionSteeringQueue } from "./steering.js";
import type {
  ResumeSessionOptions,
  SessionContinueOptions,
  SessionForkOptions,
  SessionRuntimeInfo,
  SessionSubmitOptions,
} from "./types.js";
import { inspectSessionRunOutcome, type SessionRunOutcome, type SessionRunSelector } from "./outcome.js";
import { SessionHistoryReader, type SessionHistoryQuery, type SessionHistoryPage } from "./history.js";
import { InMemorySessionStore, type SessionStore } from "./store.js";
import { toPermissionSessionEvent } from "./run-observer.js";
import { SessionRecoveryRequiredError } from "./recovery.js";
import { snapshotRuntimeState } from "./runtime-state.js";
import { SessionRuntimeLifecycle } from "./runtime-lifecycle.js";
import { SessionRunCoordinator } from "./run-coordinator.js";
import { RequestRecordingController } from "./request-recording-controller.js";
import {
  createSessionId,
  forkSession,
  requestRecordingMode,
  restoreSessionQueues,
  resumeSession,
} from "./session-opening.js";

export { SessionRecoveryRequiredError } from "./recovery.js";
export { createSessionId } from "./session-opening.js";
export type { SessionContinueOptions, SessionSubmitOptions } from "./types.js";

/** @public */
export interface SessionOptions {
  providerBodyRecording?: boolean | undefined;
  requestRecording?: "off" | "required";
  runtime: AgentRuntime;
  store?: SessionStore;
  id?: string;
  metadata?: Record<string, unknown>;
  deferBranchPositions?: boolean;
}

/** @public */
export class Session {
  private readonly requestRecorder: RequestRecordingController;
  /** @experimental */
  readonly id: string;
  /** @experimental */
  readonly metadata: Readonly<Record<string, unknown>> | undefined;
  /** @experimental */
  readonly forkOrigin: SessionForkOrigin | undefined;

  private readonly lifecycle: SessionRuntimeLifecycle;
  private readonly store: SessionStore;
  private readonly historyReader: SessionHistoryReader;
  private seq: number;
  private readonly runs: SessionRunCoordinator;
  private readonly records = new AsyncStateSerializer();
  private readonly approvalRecords = new Map<string, Promise<void>>();
  private readonly recoveries = new Map<string, SessionRecovery>();
  private persistenceFailed = false;
  private readonly steering: SessionSteeringQueue;

  private constructor(
    id: string,
    runtime: AgentRuntime,
    store: SessionStore,
    metadata: Record<string, unknown> | undefined,
    seq: number,
    history: readonly SessionEvent[] = [],
    deferBranchPositions = false,
    requestRecording: "off" | "required" = "off",
    providerBodyRecording = false,
  ) {
    this.id = id;
    this.lifecycle = new SessionRuntimeLifecycle(runtime, {
      requestRecording,
      busy: (includeQueued) => this.runs.busy(includeQueued),
      history: () => this.history(),
      record: (payload) => this.record(payload),
      assertRecovered: (allowSuspended) => this.assertRecovered(allowSuspended),
    });
    this.store = store;
    this.historyReader = new SessionHistoryReader(store);
    this.metadata = metadata === undefined ? undefined : { ...metadata };
    const created = history[0];
    this.forkOrigin =
      created?.type === "session.created" && created.fork !== undefined ? structuredClone(created.fork) : undefined;
    this.seq = seq;
    this.requestRecorder = new RequestRecordingController(history, {
      providerBodyRecording,
      record: (event) => this.record(event),
      recordBatch: (events) => this.recordBatch(events),
      fail: () => {
        this.persistenceFailed = true;
      },
    });
    this.steering = new SessionSteeringQueue((event) => this.record(event), history);
    this.runs = new SessionRunCoordinator(history, {
      id,
      lifecycle: this.lifecycle,
      steering: this.steering,
      history: () => this.history(),
      record: (event, timestamp) => this.record(event, timestamp),
      saveBranchPosition: deferBranchPositions ? undefined : (runId) => this.saveBranchPosition(runId),
      assertRecovered: () => this.assertRecovered(),
      persistenceFailed: () => this.persistenceFailed,
      failPersistence: () => {
        this.persistenceFailed = true;
      },
      recordModelRequest: requestRecording === "required" ? this.recordModelRequest : undefined,
    });
  }

  /** @public */
  static async create(options: SessionOptions): Promise<Session> {
    const id = options.id ?? createSessionId();
    const store = options.store ?? new InMemorySessionStore();
    const existing = await store.read(id);

    if (existing.length > 0) {
      throw new Error(`Session "${id}" already exists`);
    }

    const runtime = options.runtime.descriptor ?? DEFAULT_RUNTIME_DESCRIPTOR;
    const recording = requestRecordingMode(options.requestRecording);
    if (recording === "required" && options.runtime.supportsRequestRecording !== true)
      throw new Error("Runtime does not support complete request recording");
    const session = new Session(
      id,
      options.runtime,
      store,
      options.metadata,
      0,
      [],
      options.deferBranchPositions,
      recording,
      options.providerBodyRecording,
    );
    validateRuntimeDescriptor(runtime);
    const initialState =
      options.runtime.saveState === undefined ? undefined : await snapshotRuntimeState(options.runtime);
    const created: SessionEventPayload = {
      type: "session.created",
      runtime: { ...runtime },
      ...(session.metadata === undefined ? {} : { metadata: { ...session.metadata } }),
    };
    await session.record(created);
    if (initialState !== undefined) {
      await session.record({ type: "runtime.state.saved", runtime: { ...runtime }, state: initialState });
    }
    return session;
  }

  /** @public */
  static async resume(options: ResumeSessionOptions): Promise<Session> {
    return resumeSession(options, async ({ id, runtime, history, metadata, recording }) => {
      const session = new Session(
        id,
        runtime,
        options.store,
        metadata,
        history.length,
        history,
        options.deferBranchPositions,
        recording,
        options.providerBodyRecording,
      );
      await restoreSessionQueues(history, session.recoveries, session.steering);
      return session;
    });
  }

  /** @experimental */
  static async fork(options: SessionForkOptions): Promise<Session> {
    return forkSession(options, ({ id, runtime, history, metadata, recording }) => {
      return new Session(
        id,
        runtime,
        options.store,
        metadata,
        history.length,
        history,
        options.deferBranchPositions,
        recording,
        options.providerBodyRecording,
      );
    });
  }

  /** @experimental */
  async branchPositions(): Promise<readonly SessionBranchPosition[]> {
    return readSessionBranchPositions(await this.history());
  }

  /** @experimental */
  async saveForkReady(): Promise<void> {
    if (this.forkOrigin === undefined) throw new Error("Only a forked Session can save initialization readiness");
    if (this.lifecycle.closed) throw new Error("Session runtime is closed");
    this.lifecycle.assertIdle();
    if (this.persistenceFailed) throw new Error("Session persistence failed before branch initialization completed");
    if ((await this.history()).some((event) => event.type === "session.fork.ready")) return;
    await this.record({ type: "session.fork.ready" });
  }

  /** @experimental */
  async saveBranchPosition(
    runId: string,
    options: import("./branch.js").SessionBranchCompletionOptions = {},
  ): Promise<void> {
    if (this.persistenceFailed) throw new Error("Session persistence failed; reopen the Session before branching");
    if (this.runs.busy(false) || this.lifecycle.changing) {
      throw new Error("Branch positions require completed tool execution and saved Runtime state");
    }
    const history = await this.history();
    const latestStarted = [...history].reverse().find((event) => event.type === "run.started");
    if (latestStarted?.type !== "run.started" || latestStarted.runId !== runId)
      throw new Error("Only the latest completed Run can save a branch position");
    if (history.some((event) => event.type === "run.settled" && event.runId === runId)) return;
    const completed = history.some((event) => event.type === "run.completed" && event.runId === runId);
    const hostCompleted =
      options.allowYielded === true && history.some((event) => event.type === "run.yielded" && event.runId === runId);
    if (!completed && !hostCompleted) return;
    await this.record({ type: "run.settled", runId, ...(hostCompleted ? { hostCompleted: true as const } : {}) });
  }

  /** @experimental */
  submit(options: SessionSubmitOptions): Promise<RunHandle> {
    assertSessionInputOptions(options);
    return this.runs.submit(options);
  }

  /** @experimental */
  async steer(options: SessionSteerOptions): Promise<SessionSteeringInput> {
    this.assertRecovered();
    if (options.inputId !== undefined && this.runs.hasSubmittedInput(options.inputId))
      throw new Error(`Input already submitted: ${options.inputId}`);
    return this.steering.enqueue(options, this.runs.activeRunId);
  }

  /** @experimental */
  listSteeringInputs(): readonly SessionSteeringInput[] {
    return this.steering.list();
  }

  /** @experimental */
  cancelSteeringInputs(reason = "Cancelled by user"): Promise<void> {
    return this.steering.cancel(reason);
  }

  /** @experimental */
  startSteeringInput(
    inputId: string,
    options: Omit<SessionSubmitOptions, "input" | "inputId"> = {},
  ): Promise<RunHandle> {
    assertSessionInputOptions(options);
    const input = this.steering.idle(inputId);
    return this.submit({ ...options, input: input.message, inputId });
  }

  /**
   * Continue the current context without recording a new user input.
   * @experimental
   */
  continue(options: SessionContinueOptions = {}): Promise<RunHandle> {
    assertSessionInputOptions(options);
    return this.runs.continue(options);
  }

  /** @public */
  async history(): Promise<readonly SessionEvent[]> {
    await this.records.idle();
    return this.historyReader.readAll(this.id);
  }

  /** @experimental */
  async inspectRun(selector: SessionRunSelector): Promise<SessionRunOutcome> {
    return inspectSessionRunOutcome(await this.history(), selector);
  }

  /** @experimental */
  async getRuntimeInfo(): Promise<{ readonly messages: Message[]; readonly info: SessionRuntimeInfo }> {
    return this.lifecycle.getInfo();
  }

  /** @experimental */
  async suspendRuntime(): Promise<void> {
    return this.lifecycle.suspend();
  }

  /** @experimental */
  async replaceRuntime(runtime: AgentRuntime): Promise<void> {
    return this.lifecycle.replace(runtime);
  }

  /** @public */
  async closeRuntime(): Promise<void> {
    return this.lifecycle.close();
  }

  /** @experimental */
  async saveRuntimeState(): Promise<void> {
    return this.lifecycle.save();
  }

  private get runtime(): AgentRuntime {
    return this.lifecycle.runtime;
  }

  /** @public */
  async queryHistory(query: SessionHistoryQuery = {}): Promise<SessionHistoryPage> {
    await this.records.idle();
    return this.historyReader.query(this.id, query);
  }

  /** @experimental */
  recordPermissionEvent(event: RecordablePermissionEvent): Promise<void> {
    if (event.type === "rule.created" || event.type === "rule.revoked" || event.type === "rule.used") {
      return this.record(toPermissionSessionEvent(event), event.timestamp);
    }
    if (event.type === "approval.requested") {
      const operation = this.runs
        .waitFor("model.completed", event.request.context.runId, event.request.context.step)
        .then(() => this.record(toPermissionSessionEvent(event), event.timestamp));
      this.approvalRecords.set(event.request.id, operation);
      return operation;
    }

    const previous = this.approvalRecords.get(event.requestId) ?? Promise.resolve();
    const operation = previous.then(() => this.record(toPermissionSessionEvent(event), event.timestamp));
    this.approvalRecords.set(event.requestId, operation);
    void operation
      .finally(() => {
        if (this.approvalRecords.get(event.requestId) === operation) {
          this.approvalRecords.delete(event.requestId);
        }
      })
      .catch(() => undefined);
    return operation;
  }

  /** @experimental */
  async recordContextCompaction(
    compaction: SessionContextCompaction,
    afterRunStep?: { readonly runId: string; readonly step: number },
  ): Promise<void> {
    if (afterRunStep !== undefined) {
      await this.runs.waitFor("step.started", afterRunStep.runId, afterRunStep.step);
    }
    await this.record({
      type: "context.compacted",
      strategy: compaction.strategy,
      messages: [...compaction.messages],
      beforeMessageCount: compaction.beforeMessageCount,
      afterMessageCount: compaction.afterMessageCount,
      beforeEstimatedTokens: compaction.beforeEstimatedTokens,
      afterEstimatedTokens: compaction.afterEstimatedTokens,
    });
  }

  /** @experimental */
  async recordToolPresentation(presentation: SessionToolPresentation): Promise<void> {
    validateToolPresentation(presentation);
    const snapshot = JSON.parse(JSON.stringify(presentation)) as SessionToolPresentation;
    await this.record({ type: "tool.presentation", ...snapshot });
  }

  private record(payload: SessionEventPayload, timestamp = Date.now()): Promise<void> {
    return this.records.run(() => this.recordNow(payload, timestamp));
  }

  private async recordNow(payload: SessionEventPayload, timestamp: number): Promise<void> {
    const seq = this.seq + 1;
    const event: SessionEvent = {
      ...payload,
      sessionId: this.id,
      seq,
      timestamp,
    };
    try {
      await this.store.append(event);
    } catch (error) {
      this.persistenceFailed = true;
      throw error;
    }
    this.seq = seq;
  }

  /** @public */
  listRecoveries(): readonly SessionRecovery[] {
    return [...this.recoveries.values()].map((value) => structuredClone(value));
  }

  /**
   * Persist bounded, application-owned state independently of compactable messages.
   * @experimental
   */
  async recordState(key: string, value: unknown): Promise<void> {
    if (!/^[a-z][a-z0-9._-]{0,127}$/u.test(key)) throw new Error("Invalid session state key");
    const snapshot: unknown = JSON.parse(JSON.stringify(value));
    if (JSON.stringify(snapshot).length > 1_048_576) throw new Error("Session state exceeds 1 MiB");
    await this.record({ type: "state.updated", key, value: snapshot });
  }

  /**
   * The host must verify external effects and describe the finding before continuing.
   * @public
   */
  resolveRecovery(id: string, finding: string): Promise<void> {
    return this.runs.serialize(async () => {
      if (this.persistenceFailed) throw new Error("Session persistence failed; reopen the session before recovery");
      const recovery = this.recoveries.get(id);
      if (recovery === undefined) throw new Error(`Unknown recovery: ${id}`);
      if (finding.trim() === "" || finding.length > 32768)
        throw new Error("Recovery finding must contain 1-32768 characters");
      const message = userMessage(`Verified recovery of tool call ${id} (${recovery.call.name}):\n${finding}`);
      await this.record({ type: "recovery.resolved", recoveryId: id, message });
      try {
        await this.runtime.appendMessages([message]);
      } catch (error) {
        this.persistenceFailed = true;
        throw error;
      }
      this.recoveries.delete(id);
    });
  }

  private assertRecovered(allowSuspended = false): void {
    if (this.lifecycle.closed) throw new Error("Session runtime is closed");
    if (!allowSuspended && this.lifecycle.suspended) throw new Error("Session runtime is suspended");
    if (this.persistenceFailed) throw new Error("Session persistence failed; reopen the session before continuing");
    if (this.recoveries.size > 0) throw new SessionRecoveryRequiredError(this.listRecoveries());
  }

  /** @experimental */
  async listModelRequests(
    options: { afterSeq?: number; limit?: number } = {},
  ): Promise<readonly RecordedModelRequest[]> {
    const limit = options.limit ?? 50;
    if (options.afterSeq !== undefined && (!Number.isSafeInteger(options.afterSeq) || options.afterSeq < 0))
      throw new RangeError("afterSeq must be a nonnegative integer");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
      throw new RangeError("limit must be between 1 and 1000");
    return readRecordedModelRequests(await this.history())
      .filter((request) => request.seq > (options.afterSeq ?? 0))
      .slice(0, limit);
  }

  /** @experimental */
  async getModelRequest(modelCallId: string): Promise<readonly RecordedModelRequest[]> {
    return readRecordedModelRequests(await this.history()).filter((request) => request.modelCallId === modelCallId);
  }

  /** @experimental */
  readonly recordModelRequest: ModelRequestSink = (observation) => this.requestRecorder.record(observation);

  private recordBatch(batch: readonly SessionEventPayload[]): Promise<void> {
    return this.records.run(async () => {
      const events = batch.map(
        (payload, index) =>
          ({ ...payload, sessionId: this.id, seq: this.seq + index + 1, timestamp: Date.now() }) as SessionEvent,
      );
      if (this.store.appendBatch) await this.store.appendBatch(events);
      else for (const event of events) await this.store.append(event);
      this.seq += events.length;
    });
  }
}

function validateToolPresentation(presentation: SessionToolPresentation): void {
  requireNonEmpty(presentation.runId, "runId");
  requireNonEmpty(presentation.toolCallId, "toolCallId");
  requireNonEmpty(presentation.kind, "kind");
  requirePositiveSafeInteger(presentation.step, "step");
  requirePositiveSafeInteger(presentation.version, "version");
}

function requireNonEmpty(value: string, name: string): void {
  if (value.trim() === "") throw new TypeError(`${name} cannot be empty`);
}

function requirePositiveSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
}

function assertSessionInputOptions(options: { readonly stepInputSource?: unknown }): void {
  if (options.stepInputSource !== undefined)
    throw new TypeError("Session manages step input through steer(); custom stepInputSource is unsupported");
}

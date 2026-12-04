import { randomUUID } from "node:crypto";
import { DEFAULT_RUNTIME_DESCRIPTOR, jsonEqual, type AgentRuntime, type RuntimeDescriptor } from "../core/index.js";
import { readSessionBranchPositions } from "./branch.js";
import { appendForkHistory } from "./branching.js";
import type { SessionEvent, SessionEventPayload, SessionRecovery } from "./events.js";
import { SessionHistoryReader } from "./history.js";
import { interruptedRuns } from "./recovery.js";
import { replaySession } from "./replay.js";
import { adoptRuntimeState } from "./runtime-state.js";
import type { SessionSteeringQueue } from "./steering.js";
import { validateSessionHistory } from "./store.js";
import type { ResumeSessionOptions, SessionForkOptions } from "./types.js";

interface AdoptedSessionRuntime {
  readonly runtime: AgentRuntime;
  readonly descriptor: RuntimeDescriptor;
  readonly state: unknown;
  readonly migrated: boolean;
  readonly savedState: unknown;
  readonly recording: "off" | "required";
}

async function adoptSessionRuntime<T>(
  options: Pick<ResumeSessionOptions, "createRuntime" | "requestRecording">,
  history: readonly SessionEvent[],
  adopt: (value: AdoptedSessionRuntime) => T | Promise<T>,
): Promise<T> {
  const { messages, info } = replaySession(history);
  const runtime = await options.createRuntime(messages, info);
  try {
    const recording = requestRecordingMode(options.requestRecording);
    if (recording === "required" && runtime.supportsRequestRecording !== true)
      throw new Error("Runtime does not support complete request recording");
    const descriptor = runtime.descriptor ?? DEFAULT_RUNTIME_DESCRIPTOR;
    const { state, migrated } = await adoptRuntimeState(
      runtime,
      info.runtime ?? DEFAULT_RUNTIME_DESCRIPTOR,
      info.runtimeState,
    );
    return await adopt({ runtime, descriptor, state, migrated, savedState: info.runtimeState, recording });
  } catch (error) {
    return closeRejectedRuntime(runtime, error);
  }
}

interface OpenedSession {
  readonly id: string;
  readonly history: readonly SessionEvent[];
  readonly metadata: Record<string, unknown> | undefined;
  readonly runtime: AgentRuntime;
  readonly recording: "off" | "required";
}

export async function resumeSession<T>(
  options: ResumeSessionOptions,
  open: (opened: OpenedSession) => T | Promise<T>,
): Promise<T> {
  const { id, store } = options;
  const events = await new SessionHistoryReader(store).readAll(id);
  const created = events[0];
  if (created === undefined) throw new Error(`Session "${id}" does not exist`);
  validateSessionHistory(id, events);
  if (created.type !== "session.created") throw new Error(`Session "${id}" has no creation event`);
  if (events.slice(1).some((event) => event.type === "session.created"))
    throw new Error(`Session "${id}" has multiple creation events`);
  if (created.fork !== undefined && !events.some((event) => event.type === "session.fork.ready"))
    throw new Error(`Session "${id}" has an incomplete fork; inspect its history before reopening`);
  const repairs = interruptedRuns(events).map((payload, index) => ({
    ...payload,
    sessionId: id,
    seq: events.length + index + 1,
    timestamp: Date.now(),
  }));
  const history: SessionEvent[] = [...events, ...repairs];
  return adoptSessionRuntime(
    options,
    history,
    async ({ runtime, recording, descriptor, state, savedState, migrated }) => {
      for (const event of repairs) await store.append(event);
      if (migrated || !jsonEqual(state, savedState)) {
        const change: SessionEvent = {
          ...runtimeChange(descriptor, state, migrated),
          sessionId: id,
          seq: history.length + 1,
          timestamp: Date.now(),
        };
        await store.append(change);
        history.push(change);
      }
      return open({ id, history, metadata: created.metadata, runtime, recording });
    },
  );
}

export async function forkSession<T>(
  options: SessionForkOptions,
  open: (opened: OpenedSession) => T | Promise<T>,
): Promise<T> {
  const { store } = options;
  if (store.inspect === undefined) throw new Error("Session forking requires read-only store inspection");
  const source = await store.inspect(options.sourceId);
  validateSessionHistory(options.sourceId, source);
  const selected = readSessionBranchPositions(source).find((position) => position.positionSeq === options.positionSeq);
  if (selected === undefined || !selected.available)
    throw new Error(selected?.reason ?? "Selected history position has no recoverable state");
  const id = options.id ?? createSessionId();
  if (id === options.sourceId || (await store.read(id)).length > 0) throw new Error(`Session "${id}" already exists`);
  const history: SessionEvent[] = [];
  const append = (payload: SessionEventPayload, timestamp: number) =>
    history.push({ ...structuredClone(payload), sessionId: id, seq: history.length + 1, timestamp });
  const created = appendForkHistory(source, options, selected.runId, append);
  return adoptSessionRuntime(options, history, async ({ runtime, recording, descriptor, state, migrated }) => {
    if (migrated || state !== undefined) append(runtimeChange(descriptor, state, migrated), Date.now());
    for (const event of history) await store.append(event);
    if (options.deferForkReady !== true) {
      const ready: SessionEvent = {
        type: "session.fork.ready",
        sessionId: id,
        seq: history.length + 1,
        timestamp: Date.now(),
      };
      await store.append(ready);
      history.push(ready);
    }
    return open({ id, history, metadata: options.metadata ?? created.metadata, runtime, recording });
  });
}

function runtimeChange(runtime: RuntimeDescriptor, state: unknown, migrated: boolean): SessionEventPayload {
  return migrated
    ? {
        type: "runtime.changed",
        runtime: { ...runtime },
        ...(state === undefined ? {} : { state: structuredClone(state) }),
      }
    : { type: "runtime.state.saved", runtime: { ...runtime }, state: structuredClone(state) };
}

export async function restoreSessionQueues(
  history: readonly SessionEvent[],
  recoveries: Map<string, SessionRecovery>,
  steering: SessionSteeringQueue,
): Promise<void> {
  const terminal = new Map<string, SessionEvent["type"]>();
  for (const event of history) {
    if (event.type === "run.interrupted") {
      for (const recovery of event.recoveries) {
        if (recovery.status === "unknown") recoveries.set(recovery.id, recovery);
      }
    } else if (event.type === "recovery.resolved") recoveries.delete(event.recoveryId);
    if (
      event.type === "run.completed" ||
      event.type === "run.yielded" ||
      event.type === "run.cancelled" ||
      event.type === "run.failed" ||
      event.type === "run.interrupted"
    )
      terminal.set(event.runId, event.type);
  }
  const pendingRuns = new Set<string>();
  for (const input of steering.list()) {
    if (input.status !== "pending") continue;
    if (input.runId === undefined) throw new Error("Pending steering input has no Run");
    pendingRuns.add(input.runId);
  }
  for (const runId of pendingRuns) {
    const status = terminal.get(runId);
    await steering.finish(
      runId,
      status === "run.completed" || status === "run.yielded" ? "idle" : "cancelled",
      status ?? "interrupted",
    );
  }
}

export function requestRecordingMode(value: unknown): "off" | "required" {
  if (value === undefined) return "required";
  if (value !== "off" && value !== "required") throw new TypeError("requestRecording must be off or required");
  return value;
}

/** @experimental */
export function createSessionId(): string {
  return `session_${Date.now().toString(36)}_${randomUUID()}`;
}

export async function closeRejectedRuntime(runtime: AgentRuntime, error: unknown): Promise<never> {
  try {
    await runtime.close?.();
  } catch (cleanupError) {
    throw new AggregateError([error, cleanupError], "Runtime initialization and cleanup both failed", { cause: error });
  }
  throw error;
}

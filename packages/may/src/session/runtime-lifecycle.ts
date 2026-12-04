import {
  DEFAULT_RUNTIME_DESCRIPTOR,
  validateRuntimeDescriptor,
  type AgentRuntime,
  type Message,
  type RuntimeDescriptor,
} from "../core/index.js";
import type { SessionEvent, SessionEventPayload } from "./events.js";
import { replaySession } from "./replay.js";
import { adoptRuntimeState, snapshotRuntimeState } from "./runtime-state.js";
import { closeRejectedRuntime } from "./session-opening.js";
import type { SessionRuntimeInfo } from "./types.js";

interface SuspendedRuntime {
  readonly descriptor: RuntimeDescriptor;
  readonly state: unknown;
  readonly closing: Promise<void>;
}

interface RuntimeLifecycleOptions {
  readonly requestRecording: "off" | "required";
  readonly busy: (includeQueued: boolean) => boolean;
  readonly history: () => Promise<readonly SessionEvent[]>;
  readonly record: (payload: SessionEventPayload) => Promise<void>;
  readonly assertRecovered: (allowSuspended?: boolean) => void;
}

export class SessionRuntimeLifecycle {
  private suspendedRuntime: SuspendedRuntime | undefined;
  private closing: Promise<void> | undefined;
  private mutation = false;

  constructor(
    private current: AgentRuntime,
    private readonly options: RuntimeLifecycleOptions,
  ) {}

  get runtime(): AgentRuntime {
    return this.current;
  }

  get closed(): boolean {
    return this.closing !== undefined;
  }

  get suspended(): boolean {
    return this.suspendedRuntime !== undefined;
  }

  get changing(): boolean {
    return this.mutation;
  }

  assertIdle(): void {
    if (this.options.busy(true) || this.mutation) {
      throw new Error("Session runtime requires an idle boundary with no queued Runs");
    }
  }

  assertRunCanStart(): void {
    if (this.closed) throw new Error("Session runtime is closed");
    if (this.suspended) throw new Error("Session runtime is suspended");
    if (this.mutation) throw new Error("Session runtime is changing");
  }

  async getInfo(): Promise<{ readonly messages: Message[]; readonly info: SessionRuntimeInfo }> {
    this.assertIdle();
    this.mutation = true;
    try {
      return replaySession(await this.options.history());
    } finally {
      this.mutation = false;
    }
  }

  async suspend(): Promise<void> {
    if (this.closed) throw new Error("Session runtime is closed");
    if (this.suspendedRuntime !== undefined) return this.suspendedRuntime.closing;
    this.assertIdle();
    this.options.assertRecovered();
    this.mutation = true;
    try {
      const descriptor = structuredClone(this.current.descriptor ?? DEFAULT_RUNTIME_DESCRIPTOR);
      validateRuntimeDescriptor(descriptor);
      const state = await this.readState();
      if (state !== undefined) {
        if (descriptor.stateVersion === undefined) throw new Error("Stateful runtime requires a versioned descriptor");
        await this.options.record({ type: "runtime.state.saved", runtime: descriptor, state: structuredClone(state) });
      }
      const closing = Promise.resolve().then(() => this.current.close?.());
      this.suspendedRuntime = { descriptor, state: structuredClone(state), closing };
      await closing;
    } finally {
      this.mutation = false;
    }
  }

  async replace(runtime: AgentRuntime): Promise<void> {
    const previous = this.current;
    let accepted = false;
    let changing = false;
    try {
      if (this.options.requestRecording === "required" && runtime.supportsRequestRecording !== true)
        throw new Error("Runtime does not support complete request recording");
      this.assertIdle();
      this.options.assertRecovered(true);
      this.mutation = true;
      changing = true;
      const suspended = this.suspendedRuntime;
      if (suspended !== undefined) await suspended.closing;
      if (suspended !== undefined && runtime === previous)
        throw new Error("A suspended runtime requires a new replacement instance");
      const savedDescriptor = suspended?.descriptor ?? previous.descriptor ?? DEFAULT_RUNTIME_DESCRIPTOR;
      const currentDescriptor = runtime.descriptor ?? DEFAULT_RUNTIME_DESCRIPTOR;
      const saved = suspended === undefined ? await this.readState() : structuredClone(suspended.state);
      const { state, migrated } = await adoptRuntimeState(runtime, savedDescriptor, saved);
      if (migrated) {
        await this.options.record({
          type: "runtime.changed",
          runtime: { ...currentDescriptor },
          ...(state === undefined ? {} : { state: structuredClone(state) }),
        });
      } else if (state !== undefined) {
        if (currentDescriptor.stateVersion === undefined)
          throw new Error("Stateful runtime requires a versioned descriptor");
        await this.options.record({
          type: "runtime.state.saved",
          runtime: { ...currentDescriptor },
          state: structuredClone(state),
        });
      }
      this.current = runtime;
      this.suspendedRuntime = undefined;
      accepted = true;
      if (suspended === undefined && previous !== runtime) await previous.close?.();
    } catch (error) {
      if (!accepted && previous !== runtime) return closeRejectedRuntime(runtime, error);
      throw error;
    } finally {
      if (changing) this.mutation = false;
    }
  }

  async close(): Promise<void> {
    if (this.closing !== undefined) return this.closing;
    if (this.options.busy(false) || this.mutation) {
      throw new Error("Cannot close a runtime during execution or state changes");
    }
    this.closing = this.suspendedRuntime?.closing ?? Promise.resolve().then(() => this.current.close?.());
    await this.closing;
  }

  async save(): Promise<void> {
    this.assertIdle();
    if (this.closed) throw new Error("Session runtime is closed");
    if (this.suspendedRuntime !== undefined) return this.suspendedRuntime.closing;
    this.mutation = true;
    try {
      await this.persist();
    } finally {
      this.mutation = false;
    }
  }

  async persist(): Promise<void> {
    const runtime = this.current;
    if (runtime.saveState === undefined) return;
    const descriptor = runtime.descriptor;
    if (descriptor === undefined) throw new Error("Stateful runtime requires a versioned descriptor");
    const state = await snapshotRuntimeState(runtime);
    await this.options.record({
      type: "runtime.state.saved",
      runtime: { ...descriptor },
      state: structuredClone(state),
    });
  }

  private async readState(): Promise<unknown> {
    return this.current.saveState === undefined
      ? replaySession(await this.options.history()).info.runtimeState
      : snapshotRuntimeState(this.current);
  }
}

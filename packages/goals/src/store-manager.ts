import { AsyncStateSerializer } from "@sortedyuan/may/core";
import { restoreGoal } from "./state.js";
import type { GoalAgent, GoalEvent, GoalState, GoalStore } from "./types.js";

interface GoalAttachment {
  readonly agent: GoalAgent;
  readonly store: GoalStore;
  state: GoalState | undefined;
}

export class GoalStoreManager {
  private attachment: GoalAttachment | undefined;
  private attaching = false;
  private readonly operations = new AsyncStateSerializer();
  private readonly listeners = new Set<(event: GoalEvent) => void>();
  failure: unknown;

  constructor(
    private readonly elapsed: (now: number) => number,
    private readonly abort: (reason: unknown) => void,
  ) {}

  async attach(agent: GoalAgent, store: GoalStore): Promise<void> {
    if (this.attachment !== undefined || this.attaching) throw new Error("GoalController can only be attached once");
    this.attaching = true;
    try {
      const state = restoreGoal(await store.read(), agent.sessionId);
      this.attachment = { agent, store, state };
      if (state && (state.status === "active" || state.calls.some((call) => call.status === "pending"))) {
        await this.change((current) => ({
          ...current,
          status: "paused",
          reason: "Execution was interrupted; inspect session recovery before resuming.",
          calls: current.calls.map((call) => (call.status === "pending" ? { ...call, status: "unknown" } : call)),
          usage: {
            ...current.usage,
            elapsedMs:
              current.usage.elapsedMs + (current.status === "active" ? Math.max(0, Date.now() - current.updatedAt) : 0),
            usageComplete: current.usage.usageComplete && !current.calls.some((call) => call.status === "pending"),
          },
        }));
      }
    } finally {
      this.attaching = false;
    }
  }

  get state(): GoalState | undefined {
    return this.attachment?.state;
  }

  requireState(): GoalState {
    const state = this.state;
    if (state === undefined) throw new Error("No goal has been created");
    return state;
  }

  requireAgent(): GoalAgent {
    const { agent } = this.requireAttachment();
    if (this.failure !== undefined) throw this.failure;
    return agent;
  }

  subscribe(listener: (event: GoalEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(): void {
    const state = this.state;
    if (state === undefined) return;
    for (const listener of this.listeners) listener({ type: "goal.changed", goal: structuredClone(state) });
  }

  async drain(): Promise<void> {
    await this.operations.idle();
    this.listeners.clear();
  }

  change(update: (state: GoalState) => GoalState): Promise<void> {
    return this.operations.run(async () => {
      if (this.failure !== undefined) throw this.failure;
      const current = this.requireState();
      const elapsed = this.elapsed(Date.now());
      const state =
        elapsed === 0
          ? current
          : { ...current, usage: { ...current.usage, elapsedMs: current.usage.elapsedMs + elapsed } };
      await this.commit({ ...update(state), updatedAt: Date.now() });
    });
  }

  async commit(state: GoalState): Promise<void> {
    const attachment = this.requireAttachment();
    try {
      await attachment.store.write(structuredClone(state));
    } catch (error) {
      this.failure = error;
      this.abort(error);
      attachment.state = {
        ...state,
        status: "failed",
        reason: "Goal state could not be saved; reopen the session before continuing.",
      };
      this.notify();
      throw error;
    }
    attachment.state = state;
    this.notify();
  }

  private requireAttachment(): GoalAttachment {
    if (this.attachment === undefined) throw new Error("GoalController has not been attached");
    return this.attachment;
  }
}

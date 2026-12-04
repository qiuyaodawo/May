import { randomUUID } from "node:crypto";
import type { ContextFactory } from "@sortedyuan/may/context";
import type { Model, Tool } from "@sortedyuan/may/core";
import { projectGoalRequest, wrapGoalContext } from "./context-view.js";
import { checkGoalLimits, wrapGoalModel } from "./model-guard.js";
import { GoalRunner } from "./runner.js";
import { goalBudget, goalText } from "./state.js";
import { GoalStoreManager } from "./store-manager.js";
import { createTools } from "./tools.js";
import type {
  GoalAgent,
  GoalBudget,
  GoalContextOptions,
  GoalEvent,
  GoalModelOptions,
  GoalOptions,
  GoalState,
  GoalStore,
} from "./types.js";

/** 外部组件独立管理目标；Agent 仅提供通用的执行接口。
 * @experimental
 */
export class GoalController {
  private readonly storage: GoalStoreManager;
  private readonly runner: GoalRunner;
  private closed = false;

  constructor(private readonly options: GoalOptions = {}) {
    this.storage = new GoalStoreManager(
      (now) => this.runner.elapsed(now),
      (error) => this.runner.controller?.abort(error),
    );
    this.runner = new GoalRunner({
      state: () => this.storage.requireState(),
      change: (update) => this.storage.change(update),
      storageError: () => this.storage.failure,
      settled: () => this.storage.notify(),
      verify: options.verify,
    });
  }

  async attach(agent: GoalAgent, store: GoalStore): Promise<void> {
    if (this.closed) throw new Error("GoalController can only be attached once");
    await this.storage.attach(agent, store);
  }

  get isRunning(): boolean {
    return this.runner.controller !== undefined;
  }
  getGoal(): GoalState | undefined {
    const state = this.storage.state;
    return state === undefined ? undefined : structuredClone(state);
  }
  subscribe(listener: (event: GoalEvent) => void): () => void {
    return this.storage.subscribe(listener);
  }
  wait(): Promise<void> {
    return this.runner.wait();
  }

  async start(objective: string, budget: GoalBudget = {}): Promise<GoalState> {
    const agent = this.assertIdle();
    const current = this.storage.state;
    if (current && !["completed", "cancelled"].includes(current.status))
      throw new Error("Finish or cancel the existing goal before creating another");
    const text = goalText(objective, "objective");
    const limits = goalBudget(budget);
    this.options.validateBudget?.(limits);
    const now = Date.now();
    const state: GoalState = {
      version: 1,
      id: randomUUID(),
      sessionId: agent.sessionId,
      objective: text,
      status: "active",
      budget: limits,
      usage: { runs: 0, totalTokens: 0, elapsedMs: 0, usageComplete: true },
      calls: [],
      runIds: [],
      progress: "",
      createdAt: now,
      updatedAt: now,
    };
    return this.runner.launch(agent, () => this.storage.commit(state), true);
  }

  async resume(): Promise<GoalState> {
    const agent = this.assertIdle();
    const state = this.storage.requireState();
    if (!["paused", "blocked", "failed"].includes(state.status))
      throw new Error(`Cannot resume a ${state.status} goal`);
    if (state.calls.some((call) => call.status !== "settled") && state.budget.maxTotalTokens !== undefined)
      throw new Error("Goal usage is unknown; reconcileUsage() is required before resuming a token budget");
    this.options.validateBudget?.(state.budget);
    checkGoalLimits(state);
    return this.runner.launch(
      agent,
      () =>
        this.storage.change((current) => {
          const { report: _report, reason: _reason, ...rest } = current;
          return { ...rest, status: "active" };
        }),
      state.runIds.length === 0,
    );
  }

  /** 同步停止后续调度，异步结果通过 wait() 和目标事件观察。 */
  interrupt(reason = "Paused by user"): boolean {
    return this.runner.interrupt(reason);
  }

  async pause(reason = "Paused by user"): Promise<GoalState> {
    this.assertOpen();
    const normalized = goalText(reason, "reason");
    if (this.interrupt(normalized)) await this.runner.wait();
    else if (["blocked", "failed"].includes(this.storage.requireState().status))
      await this.storage.change((state) => ({ ...state, status: "paused", reason: normalized }));
    return structuredClone(this.storage.requireState());
  }

  async cancel(): Promise<GoalState> {
    this.assertOpen();
    if (this.runner.cancel()) await this.runner.wait();
    else if (!["completed", "cancelled"].includes(this.storage.requireState().status))
      await this.storage.change((current) => ({ ...current, status: "cancelled", reason: "Goal cancelled by user" }));
    return structuredClone(this.storage.requireState());
  }

  async reconcileUsage(callId: string, totalTokens: number): Promise<void> {
    this.assertIdle();
    if (!Number.isSafeInteger(totalTokens) || totalTokens < 0)
      throw new RangeError("totalTokens must be a non-negative safe integer");
    await this.storage.change((state) => {
      const call = state.calls.find((item) => item.id === callId);
      if (!call || call.status !== "unknown") throw new Error("Only an unknown call can be reconciled");
      const calls = state.calls.map((item) =>
        item.id === callId ? { ...item, status: "settled" as const, tokens: totalTokens } : item,
      );
      return {
        ...state,
        calls,
        usage: {
          ...state.usage,
          totalTokens: state.usage.totalTokens + totalTokens - (call.tokens ?? 0),
          usageComplete: calls.every((item) => item.status === "settled" && item.tokens !== undefined),
        },
      };
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.interrupt("Application closed; resume the goal explicitly after reopening");
    await this.runner.wait();
    await this.storage.drain();
  }

  instructions(): string {
    const state = this.storage.state;
    if (!this.isRunning || state?.status !== "active") return "";
    return (
      `# Active goal\n\n` +
      `An active goal is managed by the host.\n` +
      `At the beginning of each run, read get_goal and continue unfinished work.\n` +
      `Report progress through update_goal.\n` +
      `Report completion with evidence, or a blocker with the required prerequisite.\n\n` +
      `Objective: ${JSON.stringify(state.objective)}\nProgress: ${JSON.stringify(state.progress)}\n` +
      `Run: ${state.usage.runs}/${state.budget.maxRuns ?? "unlimited"}\n` +
      `Token budget: ${state.usage.totalTokens}/${state.budget.maxTotalTokens ?? "unlimited"}`
    );
  }

  wrapContextFactory(factory: ContextFactory, wrapperOptions: GoalContextOptions = {}): ContextFactory {
    return wrapGoalContext(
      factory,
      () => (wrapperOptions.includeInstructions === false ? "" : this.instructions()),
      () => this.continuationInstructions(),
      (listener) => this.subscribe(listener),
    );
  }

  private continuationInstructions(): string {
    if (!this.isRunning || this.storage.state?.status !== "active") return "";
    return "Continue the active goal from its current state.";
  }

  tools(): readonly Tool[] {
    if (!this.isRunning) return [];
    return createGoalTools(this);
  }

  async report(status: "active" | "completed" | "blocked", evidence: string): Promise<GoalState> {
    this.assertOpen();
    if (!["active", "completed", "blocked"].includes(status)) throw new TypeError("Invalid goal report status");
    const controller = this.runner.controller;
    if (controller === undefined || controller.signal.aborted || this.storage.state?.status !== "active")
      throw new Error("No running goal accepts reports");
    const text = goalText(evidence, "evidence");
    await this.storage.change((state) => {
      if (controller.signal.aborted) throw new Error("Goal execution has stopped");
      if (state.report) throw new Error("A terminal goal report is already pending");
      return status === "active"
        ? { ...state, progress: text }
        : { ...state, progress: text, report: { status, evidence: text } };
    });
    return structuredClone(this.storage.requireState());
  }

  wrapModel(model: Model, wrapperOptions: GoalModelOptions = {}): Model {
    return wrapGoalModel(
      model,
      {
        controller: () => this.runner.controller,
        state: () => this.storage.requireState(),
        change: (update) => this.storage.change(update),
        storageError: () => this.storage.failure,
        currentRequest: projectGoalRequest,
      },
      wrapperOptions,
    );
  }

  private assertOpen(): GoalAgent {
    if (this.closed) throw new Error("GoalController is closed");
    return this.storage.requireAgent();
  }

  private assertIdle(): GoalAgent {
    const agent = this.assertOpen();
    if (this.isRunning || agent.isRunning) throw new Error("An operation is already running");
    return agent;
  }
}

/** @experimental */
export function createGoalTools(goal: GoalController): readonly Tool[] {
  return createTools(goal);
}

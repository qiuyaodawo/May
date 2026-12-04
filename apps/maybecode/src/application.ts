import type { LanguageServerManager } from "@sortedyuan/lsp-tools";
import type { GitCheckpoint } from "@sortedyuan/git-workspace";
import type { GitRequestController } from "./git-request.js";
import { mediaHistory } from "./media-history.js";
import { AgentModeState, type MaybeCodeAgentMode } from "./agent-mode.js";
import { askMaybeCodeAside } from "./btw.js";
import { MaybeCodeApplicationInput } from "./application-input.js";
import { MaybeCodeApplicationEvents } from "./application-events.js";

import { applicationServices } from "@sortedyuan/may";
import type { AgentApplication } from "@sortedyuan/may";
import type { CodingExecutionEnvironment } from "@sortedyuan/coding-tools";
import {
  type ContextCompactionResult,
  type ContextCompactionStrategy,
  type ContextInspection,
  PruneOldToolResultsStrategy,
} from "@sortedyuan/may/context";
import { hasPendingServerToolInteraction, RunCancelledError, omitUndefined, type Context } from "@sortedyuan/may/core";
import type {
  ApprovalDecision,
  ApprovalDenialOptions,
  ApprovalResolveOptions,
  PermissionCheck,
  CreatePermissionRuleOptions,
} from "@sortedyuan/may/permissions";
import type { McpClientPool } from "@sortedyuan/mcp";
import type {
  SessionHistoryPage,
  SessionHistoryQuery,
  SessionSteerOptions,
  SessionSteeringInput,
  SessionSubmitOptions,
} from "@sortedyuan/may/session";

import type {
  MaybeCodeApplicationOptions,
  MaybeCodeApplicationRuntimeOptions,
  MaybeCodeCompactionSelection,
  MaybeCodeModelInfo,
  MaybeCodeModelUpdate,
  MaybeCodeSkillInfo,
} from "./application-options.js";
import type {
  DelegationRequest,
  DelegationState,
  DelegationToolRecords,
} from "@sortedyuan/coordination/delegation/types";
import type { MaybeCodeRun, MaybeCodeSessionEvent } from "./events.js";
import type { MaybeCodeInstructionState, MaybeCodeInstructions } from "./instructions.js";
import { historyMemoryService, type HistoryMemoryService } from "@sortedyuan/history-memory";
import { goalsService } from "@sortedyuan/goals/plugin";
import { delegationService } from "@sortedyuan/coordination/delegation";
import { mcpService } from "@sortedyuan/mcp/plugin";
import type { GoalController, GoalBudget } from "@sortedyuan/goals";
import type { MaybeCodePluginComposition } from "./plugins/application.js";
import type { SubagentHost } from "@sortedyuan/coordination/delegation/host";
import { openMaybeCodeApplication } from "./application-open.js";

export { DEFAULT_MAYBE_CODE_INSTRUCTIONS } from "./instructions.js";
export { createMaybeCodePlugins } from "./plugins/application.js";
export { composeDefaultPlugins as composeMaybeCodePlugins } from "@sortedyuan/may/plugin";

export type { MaybeCodeModelUpdate } from "./application-options.js";

interface MaybeCodeApplicationServices {
  readonly history: HistoryMemoryService;
  readonly modelInfo: MaybeCodeModelInfo | undefined;
  readonly goals: GoalController | undefined;
  readonly subagents: SubagentHost | undefined;
  readonly mcp: McpClientPool | undefined;
}

export class MaybeCodeApplication {
  readonly events: AsyncIterable<MaybeCodeSessionEvent>;
  readonly sessionId: string;
  readonly workspace: string;
  private readonly instructionState: MaybeCodeInstructionState;
  readonly agent: AgentApplication;
  private serviceReferences: MaybeCodeApplicationServices;
  private updatingModel = false;
  private modelUpdate: Promise<void> | undefined;
  private modelUpdateFailure: unknown;
  private readonly eventStream = new MaybeCodeApplicationEvents();
  private readonly eventRelay: Promise<void>;
  private subagentRelay: Promise<void> | undefined;
  private closed = false;
  private closing: Promise<void> | undefined;
  private readonly input: MaybeCodeApplicationInput;
  private compaction: Promise<ContextCompactionResult> | undefined;
  private removeGoalListener: (() => void) | undefined;
  private readonly modeState: AgentModeState;
  private readonly asideCancellation = new AbortController();

  private constructor(
    workspace: string,
    application: AgentApplication,
    instructions: MaybeCodeInstructionState,
    private readonly createModelPlugins: (update: MaybeCodeModelUpdate) => MaybeCodePluginComposition,
    readonly execution: CodingExecutionEnvironment,
    gitRequest: GitRequestController,
    private readonly permissionScopeId: string | undefined,
    readonly lsp?: LanguageServerManager,
    private readonly contextSource?: () => Context | undefined,
    private readonly createAsideModel?: MaybeCodeApplicationRuntimeOptions["createAsideModel"],
  ) {
    this.workspace = workspace;
    this.agent = application;
    this.modeState = new AgentModeState(application, workspace);
    this.sessionId = application.sessionId;
    this.instructionState = instructions;
    this.serviceReferences = this.readServices();
    this.input = new MaybeCodeApplicationInput(application, gitRequest, {
      isRunning: () => this.isRunning,
      closed: () => this.closed,
      updatingModel: () => this.updatingModel,
      modelUpdateFailure: () => this.modelUpdateFailure,
      goals: () => this.goals,
      subagents: () => this.subagents,
      compaction: () => this.compaction,
      historyMemory: () => this.serviceReferences.history.memory,
      trackBackground: (operation) => this.eventStream.track(operation),
      pushGitCheckpoint: (checkpoint) => this.pushGitCheckpoint(checkpoint),
    });
    this.events = this.eventStream.events;
    this.eventRelay = this.eventStream.relay(application.events);
    this.eventStream.track(this.eventRelay);
    this.connectServiceEvents();
  }

  static open(options: MaybeCodeApplicationOptions): Promise<MaybeCodeApplication> {
    return openMaybeCodeApplication(options, (...parts) => new MaybeCodeApplication(...parts));
  }

  pushGitCheckpoint(checkpoint: GitCheckpoint): void {
    this.eventStream.push({ type: "workspace.git.changed", checkpoint });
  }

  private readServices(): MaybeCodeApplicationServices {
    return {
      history: this.agent.getService(historyMemoryService),
      modelInfo: this.agent.getOptionalService(applicationServices.modelInfo),
      goals: this.agent.getOptionalService(goalsService),
      subagents: this.agent.getOptionalService(delegationService)?.get(),
      mcp: this.agent.getOptionalService(mcpService),
    };
  }

  get modelInfo() {
    return this.serviceReferences.modelInfo;
  }
  get goals() {
    return this.serviceReferences.goals;
  }
  get subagents() {
    return this.serviceReferences.subagents;
  }
  get mcp() {
    return this.serviceReferences.mcp;
  }
  get modelUpdateFailed(): boolean {
    return this.modelUpdateFailure !== undefined;
  }
  private connectServiceEvents(): void {
    const { goals, subagents } = this.serviceReferences;
    this.removeGoalListener = goals?.subscribe((event) => {
      this.eventStream.push(event);
      if (!this.updatingModel && !goals.isRunning) this.eventStream.track(this.input.resumeSteering());
    });
    this.subagentRelay = subagents === undefined ? undefined : this.eventStream.relaySubagents(subagents.events);
    if (this.subagentRelay) this.eventStream.track(this.subagentRelay);
  }

  async recordModel(runtimeOptions?: Readonly<Record<string, unknown>>): Promise<void> {
    const info = this.modelInfo;
    if (info === undefined) return;
    await this.agent.recordState("maybecode.model", {
      provider: info.provider,
      model: info.model,
      ...omitUndefined({ adapter: info.adapter, profile: info.profile }),
      runtimeOptions:
        typeof runtimeOptions?.reasoningEffort === "string" ? { reasoningEffort: runtimeOptions.reasoningEffort } : {},
    });
  }

  async updateModel(update: MaybeCodeModelUpdate): Promise<void> {
    if (this.closed) throw new Error("MaybeCode application is closed");
    if (this.isRunning || this.compaction || this.getGoal()?.status === "active") {
      throw new Error("Finish the active operation before changing the model");
    }
    if (
      [this.sessionId, ...this.ownedDelegatedSessions()].some(
        (sessionId) => this.mcp?.interactions?.list({ workspaceId: this.workspace, sessionId }).length,
      )
    ) {
      throw new Error("Finish the MCP interaction before changing the model");
    }
    this.updatingModel = true;
    const operation = (async () => {
      await this.assertModelChangeSafe();
      const composition = this.createModelPlugins(update);
      await this.replaceModelPlugins(composition, update);
    })();
    this.modelUpdate = operation;
    try {
      await operation;
    } finally {
      this.updatingModel = false;
      this.modelUpdate = undefined;
    }
  }

  async assertModelChangeSafe(): Promise<void> {
    if (this.modelUpdateFailure !== undefined) return;
    const snapshot = await this.contextSource?.()?.snapshot();
    if (snapshot && hasPendingServerToolInteraction(snapshot.messages))
      throw new Error("Continue the pending server tool interaction before changing the model");
  }

  private async replaceModelPlugins(
    composition: MaybeCodePluginComposition,
    update: MaybeCodeModelUpdate,
  ): Promise<void> {
    try {
      await this.agent.updatePlugins(composition.plugins);
      this.removeGoalListener?.();
      await this.subagentRelay;
      this.serviceReferences = this.readServices();
      this.connectServiceEvents();
      await this.recordModel(update.modelRuntimeOptions);
      this.modelUpdateFailure = undefined;
    } catch (error) {
      this.modelUpdateFailure = error;
      throw error;
    }
  }

  get isRunning(): boolean {
    return (
      this.updatingModel ||
      this.input.busy ||
      this.agent.isRunning ||
      this.goals?.isRunning === true ||
      this.subagents?.isRunning === true
    );
  }

  get instructions(): MaybeCodeInstructions {
    return {
      ...this.instructionState.current,
      effective: this.agent.getService(applicationServices.instructionSources).snapshot(),
    };
  }

  get agentMode(): MaybeCodeAgentMode {
    return this.modeState.current;
  }

  get planPath(): string {
    return this.modeState.planPath;
  }

  get agentModeInstructions(): string {
    return this.modeState.instructions;
  }

  restoreAgentMode(): Promise<void> {
    return this.modeState.restore();
  }

  async setAgentMode(mode: MaybeCodeAgentMode): Promise<void> {
    await this.input.serialize(async () => {
      if (this.input.hasRun || this.agent.isRunning || this.goals?.isRunning || this.subagents?.isRunning) {
        throw new Error("Finish the current operation before changing agent mode");
      }
      await this.modeState.set(mode);
    });
  }

  readPlan(): Promise<string | undefined> {
    return this.modeState.readPlan();
  }

  async askAside(question: string, signal?: AbortSignal): Promise<string> {
    const hostSignal = this.asideCancellation.signal;
    const active = this.agent.getOptionalService(applicationServices.model);
    const model =
      active === undefined ? undefined : (this.createAsideModel?.(this.modelInfo?.profile, active) ?? active);
    const answer = askMaybeCodeAside(
      this.contextSource?.(),
      model,
      question,
      signal === undefined ? hostSignal : AbortSignal.any([signal, hostSignal]),
    );
    this.eventStream.track(answer.catch(() => undefined));
    return await answer;
  }

  enqueueFollowUp(message: string) {
    return this.input.enqueueFollowUp(message);
  }

  listFollowUps() {
    return this.input.followUps.list();
  }

  cancelFollowUp(id?: string): boolean {
    return this.input.followUps.cancel(id);
  }

  clearFollowUps(): void {
    this.input.followUps.clear();
  }

  submit(options: SessionSubmitOptions): Promise<MaybeCodeRun> {
    return this.input.submit(options);
  }

  steer(options: SessionSteerOptions): Promise<SessionSteeringInput> {
    return this.input.steer(options);
  }

  getGoal() {
    return this.goals?.getGoal();
  }
  startGoal(objective: string, budget?: GoalBudget) {
    if (this.agentMode === "plan") throw new Error("Switch to /mode build to start a goal");
    return this.requireGoals().start(objective, budget);
  }
  resumeGoal() {
    if (this.agentMode === "plan") throw new Error("Switch to /mode build to resume a goal");
    return this.requireGoals().resume();
  }
  pauseGoal() {
    return this.requireGoals().pause();
  }
  cancelGoal() {
    return this.requireGoals().cancel();
  }
  private requireGoals(): GoalController {
    if (this.updatingModel) throw new Error("Finish the model update before changing the goal");
    if (this.modelUpdateFailure !== undefined)
      throw new Error("Model update failed; retry the model update before continuing", {
        cause: this.modelUpdateFailure,
      });
    if (!this.goals) throw new Error("Goals are disabled in this application");
    return this.goals;
  }

  retry(): Promise<MaybeCodeRun> {
    return this.input.retry();
  }

  listDelegationRequests(): readonly DelegationRequest[] {
    return this.subagents?.listRequests() ?? [];
  }

  getDelegationState(): DelegationState | undefined {
    return this.subagents?.requestState();
  }

  delegationToolRecords(taskId: string): Promise<DelegationToolRecords> {
    if (this.subagents === undefined) throw new Error("Sub-agents are disabled in this application");
    return this.subagents.toolRecords(taskId);
  }

  resolveDelegationRecovery(
    requestId: string,
    taskId: string,
    finding: string,
    outcome: { readonly status: "completed" | "failed" | "cancelled"; readonly detail: string },
  ): Promise<DelegationRequest> {
    if (this.subagents === undefined) throw new Error("Sub-agents are disabled in this application");
    return this.subagents.resolveRecovery(requestId, taskId, finding, outcome);
  }

  /** 对本 Session 以及它当前持有的子 Session 返回 true。 */
  ownsSession(sessionId: string): boolean {
    return sessionId === this.sessionId || this.subagents?.ownedSessions().includes(sessionId) === true;
  }

  ownedDelegatedSessions(): readonly string[] {
    return this.subagents?.ownedSessions() ?? [];
  }

  cancel(reason?: string): boolean {
    return this.input.cancel(reason);
  }

  resolveApproval(
    requestId: string,
    decision: ApprovalDecision,
    options?: ApprovalResolveOptions | ApprovalDenialOptions,
  ): Promise<boolean> {
    const subagent = this.subagents?.resolveApproval(requestId, decision);
    return subagent === undefined
      ? this.agent.resolveApproval(requestId, decision, options)
      : subagent.then((resolved) => resolved || this.agent.resolveApproval(requestId, decision, options));
  }

  get persistentRulesEnabled(): boolean {
    return this.permissionScopeId !== undefined;
  }
  async listPermissionRules(scopeId?: string) {
    if (this.permissionScopeId === undefined) throw new Error("持久权限规则没有启用。");
    if (scopeId !== undefined && scopeId !== this.permissionScopeId) throw new Error("权限规则范围不属于当前宿主。");
    return this.agent.listPermissionRules(this.permissionScopeId);
  }
  createPermissionRule(check: PermissionCheck, options: CreatePermissionRuleOptions) {
    return this.agent.createPermissionRule(check, options);
  }
  async createPermissionRuleFrom(id: string, options: CreatePermissionRuleOptions) {
    if (!(await this.listPermissionRules()).some((rule) => rule.id === id)) throw new Error("规则不属于当前宿主。");
    return this.agent.createPermissionRuleFrom(id, options);
  }
  async revokePermissionRule(id: string) {
    if (!(await this.listPermissionRules()).some((rule) => rule.id === id)) return false;
    return this.agent.revokePermissionRule(id);
  }

  async history() {
    return mediaHistory(await this.agent.history());
  }

  listRecoveries() {
    return this.agent.listRecoveries();
  }
  listSkills(): readonly MaybeCodeSkillInfo[] {
    const skills = this.agent.skills;
    const active = new Map(skills?.listActive().map((item) => [item.name, item]));
    const all = new Map(skills?.registry.list().map((item) => [item.name, item]));
    for (const [name, item] of active) all.set(name, item);
    return [...all.values()].map((item) => ({ ...item, active: active.has(item.name) }));
  }
  activateSkill(name: string) {
    if (this.isRunning) throw new Error("Cannot activate a skill while an operation is active");
    return this.agent.activateSkill(name);
  }
  resolveRecovery(id: string, finding: string) {
    if (this.isRunning) throw new Error("Cannot resolve recovery while an operation is active");
    return this.agent.resolveRecovery(id, finding);
  }

  queryHistory(query?: SessionHistoryQuery): Promise<SessionHistoryPage> {
    return this.agent.queryHistory(query);
  }

  branchPositions() {
    return this.agent.branchPositions();
  }

  inspectContext(): Promise<ContextInspection | undefined> {
    if (this.modelUpdateFailure !== undefined)
      throw new Error("Model update failed; retry the model update before continuing", {
        cause: this.modelUpdateFailure,
      });
    return this.agent.inspectContext();
  }

  compactContext(selection?: MaybeCodeCompactionSelection): Promise<ContextCompactionResult> {
    if (this.updatingModel || this.subagents?.isRunning === true || this.goals?.isRunning === true) {
      throw new Error("Cannot compact context while a request or goal is active");
    }
    if (this.modelUpdateFailure !== undefined)
      throw new Error("Model update failed; retry the model update before continuing", {
        cause: this.modelUpdateFailure,
      });
    const result = this.agent.compactContext(this.resolveCompactionStrategy(selection));
    this.compaction = result;
    const finished = () => {
      if (this.compaction === result) this.compaction = undefined;
    };
    void result.then(finished, finished);
    return result;
  }

  close(): Promise<void> {
    return (this.closing ??= this.closeOnce());
  }

  private async closeOnce(): Promise<void> {
    this.closed = true;
    this.asideCancellation.abort(new RunCancelledError("MaybeCode is closing"));
    this.input.followUps.clear();
    this.removeGoalListener?.();
    try {
      if (this.modelUpdate) await Promise.allSettled([this.modelUpdate]);
      const results = await Promise.allSettled([
        ...this.input.pendingOperations(() => this.agent.close()),
        this.eventRelay,
        ...(this.subagentRelay ? [this.subagentRelay] : []),
      ]);
      await this.eventStream.settle(results);
    } finally {
      try {
        try {
          await this.lsp?.close();
        } finally {
          await this.execution.close();
        }
      } finally {
        this.eventStream.close();
      }
    }
  }

  private resolveCompactionStrategy(selection: MaybeCodeCompactionSelection | undefined): ContextCompactionStrategy {
    if (selection === undefined) return this.serviceReferences.history.manual;
    if (selection === "prune-old-tool-results") {
      return new PruneOldToolResultsStrategy();
    }
    if (selection === "summary-tail") return this.serviceReferences.history.summary;
    if (selection === "history-reference") return this.serviceReferences.history.historyReference;
    if (selection === "provider-native") return requireNativeCompaction(this.serviceReferences.history.native);
    if (typeof selection === "object") return selection;
    throw new Error(`Unknown context compaction strategy: ${String(selection)}`);
  }
}

function requireNativeCompaction(strategy: ContextCompactionStrategy | undefined): ContextCompactionStrategy {
  if (strategy === undefined) {
    throw new Error("The active model does not support provider-native context compaction");
  }
  return strategy;
}

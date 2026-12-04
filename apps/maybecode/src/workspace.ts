import { mediaHistory } from "./media-history.js";
import { parsePermissionMode, type MaybeCodePermissionMode } from "./policy.js";

import type { AgentStateTransitionOptions } from "@sortedyuan/may";
import { observabilityService } from "@sortedyuan/observability/plugin";
import type { DiagnosticQuery, DiagnosticResult } from "@sortedyuan/observability";
import type { ContextCompactionResult, ContextInspection } from "@sortedyuan/may/context";
import type {
  ApprovalDecision,
  ApprovalDenialOptions,
  ApprovalResolveOptions,
  PermissionCheck,
  CreatePermissionRuleOptions,
} from "@sortedyuan/may/permissions";
import type {
  SessionHistoryPage,
  SessionHistoryQuery,
  SessionSteerOptions,
  SessionSubmitOptions,
  SessionSummary,
} from "@sortedyuan/may/session";

import type { MaybeCodeApplication } from "./application.js";
import type {
  MaybeCodeCompactionSelection,
  MaybeCodeController,
  MaybeCodeDelegationController,
  MaybeCodeFollowUpsController,
  MaybeCodeGitController,
  MaybeCodeGoalsController,
  MaybeCodeMcpController,
  MaybeCodeModelsController,
  MaybeCodeSkillsController,
} from "./controller.js";
import type { MaybeCodeEvent, MaybeCodeRun } from "./events.js";
import type { DelegationRequest } from "@sortedyuan/coordination/delegation/types";
import type { BaseWorkspace, WorkspaceState } from "./workspace-state.js";
import { openWorkspaceConfiguration } from "./workspace-configuration.js";
import { MaybeCodeWorkspaceGit } from "./workspace-git.js";
import { MaybeCodeWorkspaceModels } from "./workspace-models.js";
import { MaybeCodeWorkspaceLifecycle, MaybeCodeWorkspaceOperations } from "./workspace-operations.js";
import { MaybeCodeWorkspaceMcp } from "./workspace-mcp.js";
import type { MaybeCodeAgentMode } from "./agent-mode.js";
import type { MaybeCodeWorkspaceOptions } from "./workspace-options.js";

export type { MaybeCodeModelConfiguration, MaybeCodeWorkspaceOptions } from "./workspace-options.js";

export class MaybeCodeWorkspace implements MaybeCodeController {
  readonly events: AsyncIterable<MaybeCodeEvent>;

  private readonly manager: BaseWorkspace;
  private readonly state: WorkspaceState;
  private readonly lifecycle: MaybeCodeWorkspaceLifecycle;
  private readonly workspaceMcp = new MaybeCodeWorkspaceMcp({
    workspace: () => this.workspace,
    sessionId: () => this.sessionId,
    application: () => this.application,
    configuredMcp: () => this.state.options.mcp,
    closed: () => this.closed,
    isRunning: () => this.isRunning,
    throwIfClosed: () => this.throwIfClosed(),
    assertNoWorkspaceOperation: () => this.assertNoWorkspaceOperation(),
    ownsSession: (sessionId) => this.ownsSession(sessionId),
    transition: (action) => this.transition(action),
    submitPrepared: (...args) => this.manager.submitPrepared(...args),
    push: (event) => this.lifecycle.events.push(event),
    cancel: (reason) => this.cancel(reason),
  });
  readonly mcp: MaybeCodeMcpController = this.workspaceMcp;
  readonly git: MaybeCodeGitController;
  readonly models: MaybeCodeModelsController;
  readonly goals: MaybeCodeGoalsController;
  readonly followUps: MaybeCodeFollowUpsController;
  readonly skills: MaybeCodeSkillsController;
  readonly delegation: MaybeCodeDelegationController;
  private closed = false;
  private readonly operations: MaybeCodeWorkspaceOperations;
  private readonly workspaceGit: MaybeCodeWorkspaceGit;

  private constructor(state: WorkspaceState, manager: BaseWorkspace) {
    this.state = state;
    this.manager = manager;
    this.operations = new MaybeCodeWorkspaceOperations(
      state,
      manager,
      () => this.throwIfClosed(),
      () => this.workspaceMcp.busy,
      (reason) => this.workspaceMcp.abortOperation(reason),
    );
    this.workspaceGit = new MaybeCodeWorkspaceGit(state, manager, {
      listSessions: () => this.listSessions(),
      resumeSession: (id) => this.resumeWorkspaceSession(id),
      connectMcpEvents: () => this.workspaceMcp.connectMcpEvents(),
      push: (event) => this.lifecycle.events.push(event),
    });
    const models = new MaybeCodeWorkspaceModels(state, manager, {
      throwIfClosed: () => this.throwIfClosed(),
      assertNoWorkspaceOperation: () => this.assertNoWorkspaceOperation(),
      assertModelChangeAllowed: () => {
        if (this.workspaceMcp.busy || this.workspaceMcp.getMcpInteractions().length > 0)
          throw new Error("Finish the MCP operation before changing the model");
      },
      connectMcpEvents: () => this.workspaceMcp.connectMcpEvents(),
    });
    this.lifecycle = new MaybeCodeWorkspaceLifecycle(
      state,
      manager,
      this.operations,
      this.workspaceGit,
      this.workspaceMcp,
      (id) => this.ownsSession(id),
    );
    const workspace = this;
    this.git = {
      getWorkspaceGit: () => this.workspaceGit.getWorkspaceGit(),
      getForkPoints: async (id) => this.workspaceGit.getForkPoints(id),
      forkSession: async (id, mode) => this.runWorkspaceOperation(() => this.workspaceGit.forkSession(id, mode)),
      getCheckpoints: (id = this.sessionId) => this.workspaceGit.getCheckpoints(id),
      getWorktrees: () => this.workspaceGit.getWorktrees(),
      openWorktree: async (id) => this.runWorkspaceOperation(() => this.workspaceGit.openWorktree(id)),
      deleteWorktree: async (id) => this.runWorkspaceOperation(() => this.workspaceGit.deleteWorktree(id)),
      getChanges: async (query) => this.workspaceGit.getChanges(query),
      previewRestore: async (id, paths) =>
        this.runWorkspaceOperation(() => this.workspaceGit.previewRestore(id, paths)),
      restoreFiles: async (id) =>
        this.runWorkspaceOperation(() => this.transition(() => this.workspaceGit.restoreFiles(id))),
    };
    this.models = {
      get current() {
        return workspace.application.modelInfo;
      },
      get modelCapabilitiesAvailable() {
        return this.current?.profile !== undefined && state.options.resolveModelCapabilities !== undefined;
      },
      listModels: () => models.listModels(),
      switchModel: (profile) => models.switchModel(profile),
      setDefaultModel: (profile) => models.setDefaultModel(profile),
      getReasoningEffort: () => models.getReasoningEffort(),
      setReasoningEffort: (effort) => models.setReasoningEffort(effort),
      getModelCapabilities: (profile = this.application.modelInfo?.profile, refresh = false) =>
        models.getModelCapabilities(profile, refresh),
    };
    this.goals = {
      getGoal: () => this.application.getGoal(),
      startGoal: (objective, budget) => this.startGoal(objective, budget),
      pauseGoal: () => this.transition((app) => app.pauseGoal(), { requireIdle: false }),
      resumeGoal: () => this.resumeGoal(),
      cancelGoal: () => this.transition((app) => app.cancelGoal(), { requireIdle: false }),
    };
    this.followUps = {
      enqueueFollowUp: (message) => this.enqueueFollowUp(message),
      listFollowUps: () => this.application.listFollowUps(),
      cancelFollowUp: (id) => this.application.cancelFollowUp(id),
      clearFollowUps: () => this.application.clearFollowUps(),
    };
    this.skills = {
      get diagnostics() {
        return workspace.application.agent.skills?.registry.diagnostics ?? [];
      },
      listSkills: () => this.application.listSkills(),
      readSkill: (name) => this.readSkill(name),
      activateSkill: (name) => this.activateSkill(name),
      submitSkill: (name, input) => this.submitSkill(name, input),
    };
    this.delegation = {
      get enabled() {
        return workspace.application.subagents !== undefined;
      },
      get notifications() {
        return workspace.delegationNotifications;
      },
      setNotifications: (enabled) => this.setDelegationNotifications(enabled),
      getState: () => this.application.getDelegationState(),
      listRequests: () => this.application.listDelegationRequests(),
      toolRecords: (taskId) => this.application.delegationToolRecords(taskId),
      resolveDelegationRecovery: (...args) => this.resolveDelegationRecovery(...args),
    };
    this.events = this.lifecycle.events;
    this.workspaceMcp.connectMcpEvents();
  }

  static async open(options: MaybeCodeWorkspaceOptions): Promise<MaybeCodeWorkspace> {
    const { state, manager } = await openWorkspaceConfiguration(options);
    const product = new MaybeCodeWorkspace(state, manager);
    await product.workspaceGit.syncWorktreeProcess();
    return product;
  }

  get sessionId(): string {
    return this.manager.sessionId;
  }

  get workspace(): string {
    return this.manager.workspace;
  }

  private get application(): MaybeCodeApplication {
    return this.manager.activeApplication;
  }

  private transition<T>(
    action: (application: MaybeCodeApplication) => T | Promise<T>,
    options?: AgentStateTransitionOptions,
  ): Promise<T> {
    return this.manager.runStateTransition(action, options);
  }

  private assertNoWorkspaceOperation(): void {
    this.operations.assertAvailable();
  }

  private runWorkspaceOperation<T>(work: () => Promise<T>, requireIdle = true): Promise<T> {
    return this.operations.run(work, requireIdle, () => this.workspaceMcp.getMcpInteractions().length > 0);
  }

  get permissionMode(): MaybeCodePermissionMode {
    return this.state.options.permissionMode ?? "default";
  }

  private get delegationNotifications(): boolean {
    return this.state.options.delegationNotifications ?? false;
  }

  private setDelegationNotifications(enabled: boolean): void {
    this.throwIfClosed();
    if (typeof enabled !== "boolean") throw new TypeError("delegationNotifications must be boolean");
    this.state.options = { ...this.state.options, delegationNotifications: enabled };
  }

  async setPermissionMode(mode: MaybeCodePermissionMode): Promise<void> {
    this.assertNoWorkspaceOperation();
    this.throwIfClosed();
    parsePermissionMode(mode);
    await this.transition(
      () => {
        if (mode === this.permissionMode) return;
        if (
          this.isRunning ||
          this.application.getGoal()?.status === "active" ||
          this.workspaceMcp.getMcpInteractions().length > 0
        ) {
          throw new Error("Pause or cancel the current operation before changing permission mode");
        }
        this.state.options = { ...this.state.options, permissionMode: mode };
        this.lifecycle.events.push({ type: "permission-mode.changed", mode });
      },
      { activeOperationMessage: "Pause or cancel the current operation before changing permission mode" },
    );
  }

  get isRunning(): boolean {
    return this.operations.isRunning;
  }

  private readSkill(name: string) {
    this.assertNoWorkspaceOperation();
    return this.transition(
      async ({ agent }) => {
        if (!agent.skills) throw new Error("Skills are disabled");
        return agent.skills.listActive().find((item) => item.name === name) ?? agent.skills.registry.load(name);
      },
      { requireIdle: false },
    );
  }

  private activateSkill(name: string) {
    this.assertNoWorkspaceOperation();
    return this.transition((app) => app.activateSkill(name));
  }

  private submitSkill(name: string, input: string): Promise<MaybeCodeRun> {
    this.assertNoWorkspaceOperation();
    return this.manager.submitPrepared(async () => {
      await this.application.activateSkill(name);
      return { input: `Use the ${name} skill for this task:\n${input}` };
    });
  }

  ownsSession(sessionId: string): boolean {
    return sessionId === this.sessionId || this.application.ownsSession(sessionId);
  }

  get agentMode(): MaybeCodeAgentMode {
    return this.application.agentMode;
  }

  get planPath() {
    return this.application.planPath;
  }

  readPlan() {
    return this.application.readPlan();
  }

  get instructions() {
    return this.application.instructions;
  }

  get persistentRulesEnabled() {
    return this.application.persistentRulesEnabled;
  }

  get lsp(): MaybeCodeController["lsp"] {
    return this.application.lsp;
  }

  listSteeringInputs() {
    return this.application.agent.listSteeringInputs();
  }

  setAgentMode(mode: MaybeCodeAgentMode): Promise<void> {
    this.assertNoWorkspaceOperation();
    return this.transition((app) => app.setAgentMode(mode));
  }

  askAside(question: string, signal?: AbortSignal): Promise<string> {
    this.assertNoWorkspaceOperation();
    return this.application.askAside(question, signal);
  }

  private enqueueFollowUp(message: string) {
    this.assertNoWorkspaceOperation();
    return this.application.enqueueFollowUp(message);
  }

  async submit(options: SessionSubmitOptions): Promise<MaybeCodeRun> {
    return this.operations.submit(options);
  }

  async steer(options: SessionSteerOptions) {
    return this.operations.steer(options);
  }

  private startGoal(objective: string, budget?: import("@sortedyuan/goals").GoalBudget) {
    this.assertNoWorkspaceOperation();
    return this.transition((app) => app.startGoal(objective, budget));
  }
  private resumeGoal() {
    this.assertNoWorkspaceOperation();
    return this.transition((app) => app.resumeGoal());
  }

  retry(): Promise<MaybeCodeRun> {
    this.assertNoWorkspaceOperation();
    return this.manager.retry();
  }

  cancel(reason?: string): boolean {
    return this.operations.cancel(reason);
  }

  resolveApproval(
    requestId: string,
    decision: ApprovalDecision,
    options?: ApprovalResolveOptions | ApprovalDenialOptions,
  ): Promise<boolean> {
    return this.manager.resolveApproval(requestId, decision, options);
  }

  listPermissionRules(scopeId?: string) {
    return this.manager.listPermissionRules(scopeId);
  }
  createPermissionRule(check: PermissionCheck, options: CreatePermissionRuleOptions) {
    return this.manager.createPermissionRule(check, options);
  }
  createPermissionRuleFrom(id: string, options: CreatePermissionRuleOptions) {
    return this.transition((app) => app.createPermissionRuleFrom(id, options));
  }
  revokePermissionRule(id: string) {
    return this.manager.revokePermissionRule(id);
  }

  listSessions(): Promise<readonly SessionSummary[]> {
    return this.manager.listSessions();
  }

  async readSessionHistory(sessionId: string) {
    return mediaHistory(await this.manager.readSessionHistory(sessionId));
  }

  async newSession(): Promise<string> {
    return this.runWorkspaceOperation(() => this.newWorkspaceSession(), false);
  }

  private async newWorkspaceSession(): Promise<string> {
    const sessionId = await this.manager.newSession();
    await this.workspaceGit.syncWorktreeProcess();
    this.workspaceMcp.connectMcpEvents();
    return sessionId;
  }

  async resumeSession(sessionId: string): Promise<void> {
    return this.runWorkspaceOperation(() => this.resumeWorkspaceSession(sessionId), false);
  }

  private async resumeWorkspaceSession(sessionId: string): Promise<void> {
    await this.manager.resumeSession(sessionId);
    await this.workspaceGit.syncWorktreeProcess();
    this.workspaceMcp.connectMcpEvents();
  }

  renameSession(sessionId: string, title: string): Promise<void> {
    this.assertNoWorkspaceOperation();
    return this.manager.renameSession(sessionId, title);
  }

  async deleteSession(sessionId: string): Promise<boolean> {
    return this.runWorkspaceOperation(() => this.deleteWorkspaceSession(sessionId));
  }

  private async deleteWorkspaceSession(sessionId: string): Promise<boolean> {
    const deleted = await this.manager.deleteSession(sessionId);
    if (deleted) await this.workspaceGit.detachSession(sessionId);
    return deleted;
  }

  getTelemetry(query: DiagnosticQuery = {}): DiagnosticResult | undefined {
    const sessionId = query.sessionId ?? this.sessionId;
    if (!this.ownsSession(sessionId)) throw new Error("Telemetry session does not belong to this workspace");
    return this.application.agent
      .getOptionalService(observabilityService)
      ?.diagnostics?.getDiagnostics({ ...query, sessionId });
  }

  async history() {
    return mediaHistory(await this.manager.history());
  }

  listRecoveries() {
    return this.manager.listRecoveries();
  }
  resolveRecovery(id: string, finding: string) {
    this.assertNoWorkspaceOperation();
    return this.manager.resolveRecovery(id, finding);
  }

  private resolveDelegationRecovery(
    requestId: string,
    taskId: string,
    finding: string,
    outcome: { readonly status: "completed" | "failed" | "cancelled"; readonly detail: string },
  ): Promise<DelegationRequest> {
    this.assertNoWorkspaceOperation();
    return this.application.resolveDelegationRecovery(requestId, taskId, finding, outcome);
  }

  queryHistory(query?: SessionHistoryQuery): Promise<SessionHistoryPage> {
    return this.manager.queryHistory(query);
  }

  inspectContext(): Promise<ContextInspection | undefined> {
    return this.manager.inspectContext();
  }

  compactContext(strategy?: MaybeCodeCompactionSelection): Promise<ContextCompactionResult> {
    this.assertNoWorkspaceOperation();
    return this.manager.compactContext(strategy);
  }

  close(): Promise<void> {
    this.closed = true;
    return this.lifecycle.close();
  }

  private throwIfClosed(): void {
    if (this.closed) throw new Error("MaybeCode workspace is closed");
  }
}

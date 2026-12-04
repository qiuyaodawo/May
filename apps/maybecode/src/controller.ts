import type { AgentWorkspaceController } from "@sortedyuan/may";
import type { GoalBudget, GoalState } from "@sortedyuan/goals";
import type { LanguageServerManager } from "@sortedyuan/lsp-tools";
import type {
  DelegationRequest,
  DelegationState,
  DelegationToolRecords,
} from "@sortedyuan/coordination/delegation/types";
import type { McpClientPool, McpServerStatus, McpResourceSubscription, McpInteractionBroker } from "@sortedyuan/mcp";
import type { MaybeCodeProductEvent, MaybeCodeRun, MaybeCodeSessionEvent } from "./events.js";
import type { SkillDocument, SkillRegistry } from "@sortedyuan/may/skills";
import type { MaybeCodePermissionMode } from "./policy.js";
import type { MaybeCodeAgentMode } from "./agent-mode.js";
import type { MaybeCodeFollowUp } from "./follow-up-queue.js";
import type { UiForkPoint, UiWorkspaceGit, UiCheckpoint, UiWorktree, UiWorkspaceDiff } from "@sortedyuan/ui-client";
import type { MaybeCodeCompactionSelection, MaybeCodeModelInfo, MaybeCodeSkillInfo } from "./application-options.js";
import type { MaybeCodeInstructions } from "./instructions.js";

export type {
  MaybeCodeAutoCompactionMode,
  MaybeCodeCompactionSelection,
  MaybeCodeCompactionStrategyName,
  MaybeCodeModelInfo,
  MaybeCodeSkillInfo,
} from "./application-options.js";

/** @experimental */
export interface MaybeCodeModelProfile {
  readonly searchStatus?: string;
  readonly name: string;
  readonly provider: string;
  readonly adapter: string;
  readonly model: string;
  readonly isDefault: boolean;
  /** Effort configured by provider/model options before runtime overrides. */
  readonly reasoningEffort?: string;
}

/** @experimental */
export interface MaybeCodeReasoningEffortState {
  readonly status: "known" | "unsupported" | "unknown";
  readonly source: "user" | "provider" | "builtin" | "adapter" | "unknown";
  readonly efforts: readonly string[];
  readonly defaultEffort?: string;
  readonly effectiveEffort?: string;
  readonly overridden: boolean;
}

/** @experimental */
export interface MaybeCodeController extends Omit<
  AgentWorkspaceController<MaybeCodeSessionEvent, MaybeCodeProductEvent, MaybeCodeCompactionSelection, MaybeCodeRun>,
  "forkSession"
> {
  readonly git?: MaybeCodeGitController;
  readonly mcp: MaybeCodeMcpController;
  readonly models: MaybeCodeModelsController;
  readonly goals: MaybeCodeGoalsController;
  readonly followUps: MaybeCodeFollowUpsController;
  readonly skills: MaybeCodeSkillsController;
  readonly delegation: MaybeCodeDelegationController;
  readonly lsp?: Pick<LanguageServerManager, "status" | "restart"> | undefined;
  readonly instructions: MaybeCodeInstructions;
  readonly agentMode: MaybeCodeAgentMode;
  readonly planPath: string;
  readonly permissionMode: MaybeCodePermissionMode;
  readonly persistentRulesEnabled: boolean;
  setPermissionMode(mode: MaybeCodePermissionMode): Promise<void>;
  setAgentMode(mode: MaybeCodeAgentMode): Promise<void>;
  readPlan(): Promise<string | undefined>;
  askAside(question: string, signal?: AbortSignal): Promise<string>;
  steer?(
    options: import("@sortedyuan/may/session").SessionSteerOptions,
  ): Promise<import("@sortedyuan/may/session").SessionSteeringInput>;
  listSteeringInputs(): readonly import("@sortedyuan/may/session").SessionSteeringInput[];
  ownsSession?(sessionId: string): boolean;
  getTelemetry?(
    query?: import("@sortedyuan/observability").DiagnosticQuery,
  ): import("@sortedyuan/observability").DiagnosticResult | undefined;
}

/** @experimental */
export interface MaybeCodeGitController {
  getForkPoints?(sessionId?: string): Promise<readonly UiForkPoint[]>;
  forkSession?(pointId: string, mode: "current" | "worktree"): Promise<string>;
  getWorkspaceGit?(): Promise<UiWorkspaceGit>;
  getCheckpoints?(sessionId?: string): Promise<readonly UiCheckpoint[]>;
  getWorktrees?(): Promise<readonly UiWorktree[]>;
  openWorktree?(id: string): Promise<void>;
  deleteWorktree?(id: string): Promise<void>;
  previewRestore?(runId: string, paths: readonly string[]): Promise<{ previewId: string; diff: UiWorkspaceDiff }>;
  restoreFiles?(previewId: string): Promise<void>;
  getChanges?(query: {
    readonly scope: "run" | "session" | "workspace";
    readonly runId?: string;
    readonly commit?: string;
  }): Promise<UiWorkspaceDiff>;
}

/** @experimental */
export interface MaybeCodeGoalsController {
  getGoal(): GoalState | undefined;
  startGoal?(objective: string, budget?: GoalBudget): Promise<GoalState>;
  resumeGoal?(): Promise<GoalState>;
  pauseGoal?(): Promise<GoalState>;
  cancelGoal?(): Promise<GoalState>;
}

/** @experimental */
export interface MaybeCodeFollowUpsController {
  enqueueFollowUp(message: string): MaybeCodeFollowUp;
  listFollowUps(): readonly MaybeCodeFollowUp[];
  cancelFollowUp(id?: string): boolean;
  clearFollowUps(): void;
}

/** @experimental */
export interface MaybeCodeSkillsController {
  listSkills(): readonly MaybeCodeSkillInfo[];
  readonly diagnostics: SkillRegistry["diagnostics"];
  readSkill?(name: string): Promise<SkillDocument>;
  activateSkill?(name: string): Promise<SkillDocument>;
  submitSkill?(name: string, input: string): Promise<MaybeCodeRun>;
}

/** @experimental */
export interface MaybeCodeDelegationController {
  readonly enabled: boolean;
  readonly notifications?: boolean;
  setNotifications?(enabled: boolean): void;
  getState(): DelegationState | undefined;
  listRequests(): readonly DelegationRequest[];
  toolRecords(taskId: string): Promise<DelegationToolRecords>;
  resolveDelegationRecovery?(
    requestId: string,
    taskId: string,
    finding: string,
    outcome: { readonly status: "completed" | "failed" | "cancelled"; readonly detail: string },
  ): Promise<DelegationRequest>;
}

/** @experimental */
export interface MaybeCodeMcpController {
  getMcpStatus(): Promise<readonly McpServerStatus[]>;
  getMcpInteractions?(): ReturnType<McpInteractionBroker["list"]>;
  respondMcpInteraction?(id: string, response: Parameters<McpInteractionBroker["respond"]>[2]): boolean;
  refreshMcp?(serverId?: string): Promise<void>;
  reconnectMcp?(serverId: string): Promise<void>;
  getMcpCatalog?: McpClientPool["catalog"];
  readMcpResource?: McpClientPool["readResource"];
  readMcpResourceTemplate?: McpClientPool["readResourceTemplate"];
  getMcpPrompt?: McpClientPool["getPrompt"];
  completeMcp?: McpClientPool["complete"];
  listMcpTasks?(): ReturnType<McpClientPool["listTasks"]>;
  getMcpTask?: McpClientPool["getTask"];
  updateMcpTask?: McpClientPool["updateTask"];
  waitMcpTask?: McpClientPool["waitTask"];
  cancelMcpTask?: McpClientPool["cancelTask"];
  forgetMcpTask?(serverId: string, id: string): Promise<void>;
  submitMcpTask?(serverId: string, id: string, instruction?: string): Promise<import("./events.js").MaybeCodeRun>;
  watchMcpResource?(serverId: string, uri: string): Promise<McpResourceSubscription>;
  unwatchMcpResource?(serverId: string, uri: string): Promise<void>;
  submitMcpResource?(serverId: string, uri: string, instruction?: string): Promise<import("./events.js").MaybeCodeRun>;
  submitMcpPrompt?(
    serverId: string,
    name: string,
    args?: Readonly<Record<string, string>>,
  ): Promise<import("./events.js").MaybeCodeRun>;
}

/** @experimental */
export interface MaybeCodeModelsController {
  readonly current: MaybeCodeModelInfo | undefined;
  listModels(): Promise<readonly MaybeCodeModelProfile[]>;
  getModelCapabilities?(
    profile?: string,
    refresh?: boolean,
  ): Promise<import("@sortedyuan/providers").ModelCapabilities>;
  readonly modelCapabilitiesAvailable?: boolean;
  switchModel(profile: string): Promise<MaybeCodeModelInfo>;
  /** Persist the profile used by future launches without switching models. */
  setDefaultModel(profile: string): Promise<void>;
  getReasoningEffort(): Promise<MaybeCodeReasoningEffortState>;
  /** Set an active-profile override, or clear it with undefined. */
  setReasoningEffort(effort?: string): Promise<MaybeCodeReasoningEffortState>;
}

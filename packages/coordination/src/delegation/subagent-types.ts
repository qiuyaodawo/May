import type { AgentApplicationPermissionOptions, ApplicationExecution } from "@sortedyuan/may";
import type { ContextBudget, ContextCompactionStrategy } from "@sortedyuan/may/context";
import type { Model, RunBudget, Tool, TraceAttributes, Tracer, UserMessage } from "@sortedyuan/may/core";
import type { AutoCompactionMode } from "@sortedyuan/history-memory";
import type { PermissionPolicy } from "@sortedyuan/may/permissions";
import type { SessionStore } from "@sortedyuan/may/session";
import type { SkillRegistry } from "@sortedyuan/may/skills";
import type { CodingExecutionEnvironment, FetchToolOptions } from "@sortedyuan/coding-tools";
import type {
  CoordinationAgent,
  CoordinationLimits,
  CoordinationPolicy,
  CoordinationSnapshot,
  CoordinationTask,
} from "../types.js";
import type { FileCoordinationStore } from "../file-store.js";
import type { DelegationEvent, DelegationRequest, DelegationTask } from "./delegation.js";
import type { SharedWorkspaceFileGuard } from "./subagent-files.js";
import type { SubagentConfiguration, SubagentRole } from "./subagents.js";

/** @experimental */
export interface DelegationHostBehavior {
  readonly closingMessage?: string;
  readonly recoveryHint?: string;
  readonly agentName?: string;
  readonly version?: string;
}

/** @experimental */
export interface SubagentRequestPlan {
  readonly input: string | UserMessage;
  readonly record: string;
  readonly inputId?: string;
  readonly runBudget?: RunBudget;
  readonly shouldYield?: () => boolean;
  readonly signal?: AbortSignal;
  readonly traceAttributes?: TraceAttributes;
}

/** @experimental */
export interface SubagentHostOptions extends DelegationHostBehavior {
  readonly execution?: CodingExecutionEnvironment;
  readonly fetch?: FetchToolOptions;
  readonly configuration: SubagentConfiguration;
  readonly workspace: string;
  readonly dataDirectory: string;
  readonly sessionId: string;
  readonly application: Pick<ApplicationExecution, "submit" | "continue" | "resolveApproval">;
  readonly store: SessionStore;
  readonly model: Model;
  readonly requestRecording: "off" | "required";
  readonly providerBodyRecording: boolean;
  readonly createRoleModel?: (role: SubagentRole) => Model | undefined;
  readonly contextBudgetFor?: (role: SubagentRole) => ContextBudget | undefined;
  readonly instructions: string;
  readonly instructionsSource?: () => string;
  readonly projectInstructionsSource?: () => string;
  readonly prepareInstructions?: () => Promise<void>;
  readonly beforeToolExecute?: AgentApplicationPermissionOptions["beforeToolExecute"];
  readonly permissionModeSource?: () => string;
  readonly permissionPolicy: PermissionPolicy;
  readonly fileGuard?: SharedWorkspaceFileGuard;
  readonly skills?: SkillRegistry;
  readonly toolSource?: () => Iterable<Tool>;
  readonly contextBudget?: ContextBudget;
  readonly compactionStrategy?: ContextCompactionStrategy;
  readonly autoCompactionMode: AutoCompactionMode;
  readonly maxSteps?: number | null;
  readonly tracer?: Tracer;
  readonly traceAttributes?: TraceAttributes;
  readonly loadRequests: () => Promise<readonly DelegationRequest[]>;
  readonly saveRequests: (requests: readonly DelegationRequest[]) => Promise<void>;
}

export interface SubagentRequestHost<Request> {
  readonly options: SubagentHostOptions;
  requests: DelegationRequest[];
  directory(requestId: string): string;
  coordinationStore(requestId: string): FileCoordinationStore;
  agents(mode: "submit" | "continue"): Record<string, CoordinationAgent>;
  policy(): CoordinationPolicy;
  limits(): Partial<CoordinationLimits>;
  emit(event: DelegationEvent): void;
  release(request: Request): Promise<void>;
  trackApproval(requestId: string, taskId: string): void;
  forgetApproval(requestId: string): void;
  projectTask(
    task: CoordinationTask,
    snapshot: CoordinationSnapshot,
    changedFiles: ReadonlyMap<string, readonly string[]>,
  ): DelegationTask;
}

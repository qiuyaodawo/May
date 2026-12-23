import type { CodingExecutionIsolation, FetchToolOptions } from "@sortedyuan/coding-tools";
import type { SubagentConfiguration, SubagentRole } from "@sortedyuan/coordination/delegation/configuration";
import type { AgentApplicationFork } from "@sortedyuan/may";
import type { GitCheckpoint, ProjectGitWorkspace } from "@sortedyuan/git-workspace";
import type {
  ContextBudget,
  ContextCompactionStrategy,
  ContextFactory,
  ContextSummarizer,
} from "@sortedyuan/may/context";
import type { Model, RunBudget, Tool, TraceAttributes, Tracer } from "@sortedyuan/may/core";
import type { PermissionPolicy, PermissionRuleStore } from "@sortedyuan/may/permissions";
import type { AnyPlugin } from "@sortedyuan/may/plugin";
import type { SessionStore } from "@sortedyuan/may/session";
import type { SkillDescriptor, SkillRegistry } from "@sortedyuan/may/skills";
import type { MaybeCodePermissionMode } from "./policy.js";
import type { MaybeCodeLspSettings, MaybeCodeWebSearchSettings } from "./settings.js";

/** @experimental */
export interface MaybeCodeSkillInfo extends SkillDescriptor {
  readonly active: boolean;
}

/** @experimental */
export interface MaybeCodeModelInfo {
  readonly searchStatus?: string;
  readonly profile?: string;
  readonly provider: string;
  readonly adapter?: string;
  readonly model: string;
}

/** @experimental */
export type MaybeCodeAutoCompactionMode = "prune-summary" | "history-reference" | "provider-native";

/** @experimental */
export type MaybeCodeCompactionStrategyName =
  "prune-old-tool-results" | "summary-tail" | "history-reference" | "provider-native";

/** @experimental */
export type MaybeCodeCompactionSelection = MaybeCodeCompactionStrategyName | ContextCompactionStrategy;

export interface MaybeCodeModelUpdate {
  readonly model: Model;
  readonly modelInfo: MaybeCodeModelInfo;
  readonly modelRuntimeOptions?: Readonly<Record<string, unknown>>;
  readonly contextBudget?: ContextBudget;
}

export interface MaybeCodeSubagentOptions {
  readonly configuration?: SubagentConfiguration;
  readonly dataDirectory?: string;
  readonly createRoleModel?: (role: SubagentRole) => Model | undefined;
  readonly contextBudgetFor?: (role: SubagentRole) => ContextBudget | undefined;
  readonly toolSource?: () => Iterable<Tool>;
}

export interface MaybeCodeApplicationOptions {
  readonly workspace: string;
  readonly dataDirectory?: string;
  readonly gitWorkspace?: ProjectGitWorkspace;
  readonly onGitCheckpoint?: (checkpoint: GitCheckpoint) => void;
  readonly session: MaybeCodeApplicationSessionOptions;
  readonly runtime?: MaybeCodeApplicationRuntimeOptions;
  readonly context?: MaybeCodeApplicationContextOptions;
  readonly permissions?: MaybeCodeApplicationPermissionOptions;
  readonly plugins?: MaybeCodeApplicationPluginOptions;
  readonly tracing?: MaybeCodeApplicationTracingOptions;
}

export interface MaybeCodeApplicationSessionOptions {
  readonly store: SessionStore;
  readonly sessionId?: string;
  readonly resume?: boolean;
  readonly fork?: AgentApplicationFork;
  readonly sessionMetadata?: Readonly<Record<string, unknown>>;
}

export interface MaybeCodeApplicationRuntimeOptions {
  readonly lsp?: false | MaybeCodeLspSettings;
  readonly webSearch?: false | MaybeCodeWebSearchSettings;
  readonly searchToolsForModel?: (model: MaybeCodeModelInfo | undefined) => Promise<readonly Tool[]>;
  readonly execution?: CodingExecutionIsolation;
  readonly fetch?: FetchToolOptions;
  readonly model?: Model;
  readonly modelInfo?: MaybeCodeModelInfo;
  readonly createAsideModel?: (profile: string | undefined, active: Model | undefined) => Model;
  readonly modelRuntimeOptions?: Readonly<Record<string, unknown>>;
  readonly tools?: Iterable<Tool>;
  readonly additionalTools?: Iterable<Tool>;
  readonly toolSource?: () => Iterable<Tool>;
  readonly instructions?: string;
  readonly instructionsDirectory?: string;
  readonly maxSteps?: number | null;
  readonly budgetAwareness?: boolean;
  readonly delivery?: boolean;
  readonly runBudget?: RunBudget;
}

export interface MaybeCodeApplicationPermissionOptions {
  readonly permissionPolicy?: PermissionPolicy;
  readonly permissionRuleStore?: PermissionRuleStore;
  readonly permissionScopeId?: string;
  readonly permissionModeSource?: () => MaybeCodePermissionMode;
}

export interface MaybeCodeApplicationTracingOptions {
  readonly requestRecording?: "off" | "required";
  readonly providerBodyRecording?: boolean;
  readonly tracer?: Tracer;
  readonly traceAttributes?: TraceAttributes;
}

export interface MaybeCodeApplicationContextOptions {
  readonly contextFactory?: ContextFactory;
  readonly contextBudget?: ContextBudget;
  readonly compactionStrategy?: ContextCompactionStrategy;
  readonly autoCompactionStrategies?: readonly ContextCompactionStrategy[];
  readonly autoCompactionMode?: MaybeCodeAutoCompactionMode;
  readonly contextSummarizer?: ContextSummarizer;
}

export interface MaybeCodeApplicationPluginOptions {
  readonly items?: readonly AnyPlugin[];
  readonly skills?: SkillRegistry | false;
  readonly skillDirectories?: readonly string[];
  readonly goals?: false;
  readonly subagents?: false | MaybeCodeSubagentOptions;
}

export type MaybeCodeApplicationSettings = Pick<
  MaybeCodeApplicationOptions,
  "workspace" | "dataDirectory" | "gitWorkspace" | "onGitCheckpoint"
> &
  MaybeCodeApplicationSessionOptions &
  MaybeCodeApplicationRuntimeOptions &
  MaybeCodeApplicationPermissionOptions &
  MaybeCodeApplicationTracingOptions &
  MaybeCodeApplicationContextOptions &
  Omit<MaybeCodeApplicationPluginOptions, "items"> & {
    readonly plugins?: readonly AnyPlugin[];
  };

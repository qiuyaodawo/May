import type { ContextBudget, ContextCompactionStrategy, ContextFactory } from "../context/index.js";
import type { Model, Tool, ToolExecutor, ToolScheduler, Tracer, TraceAttributes, RunBudget } from "../core/index.js";
import type { AnyPlugin, PluginHostOptions } from "../plugin/index.js";
import type { PermissionCheck, PermissionPolicy, PermissionRuleStore } from "../permissions/index.js";
import type { SessionStore } from "../session/index.js";
import type { SessionHistoryToolOptions } from "../session/tools.js";
import type { SkillRegistry } from "../skills/index.js";

/** @experimental */
export interface AgentToolPresentation {
  readonly kind: string;
  readonly version: number;
  readonly data: unknown;
}

/** @experimental */
export interface AgentApplicationOptions {
  readonly session: AgentApplicationSessionOptions;
  readonly runtime?: AgentApplicationRuntimeOptions;
  readonly context?: AgentApplicationContextOptions;
  readonly permissions?: AgentApplicationPermissionOptions;
  readonly plugins?: AgentApplicationPluginOptions;
  readonly tracing?: AgentApplicationTracingOptions;
}

/** @experimental */
export interface AgentApplicationSessionOptions {
  readonly store: SessionStore;
  readonly sessionId?: string;
  readonly resume?: boolean;
  readonly fork?: AgentApplicationFork;
  readonly forkStateKeys?: readonly string[];
  readonly forkPluginIds?: readonly string[];
  readonly forkStateTransform?: (key: string, value: unknown) => unknown;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly sessionHistory?: false | (Omit<SessionHistoryToolOptions, "source"> & { readonly retrieval?: boolean });
  readonly validateSession?: (metadata: Readonly<Record<string, unknown>> | undefined) => void | Promise<void>;
  readonly closeReason?: string;
}

/** @experimental */
export interface AgentApplicationRuntimeOptions {
  readonly model?: Model;
  readonly tools?: Iterable<Tool>;
  readonly toolSource?: () => Iterable<Tool>;
  readonly toolScope?: Readonly<Record<string, string>>;
  readonly toolExecutor?: ToolExecutor;
  readonly toolScheduler?: ToolScheduler;
  readonly instructions?: string;
  readonly skills?: SkillRegistry;
  readonly maxSteps?: number | null;
  readonly runBudget?: RunBudget;
  readonly responseFormat?: import("../core/index.js").ModelResponseFormat;
}

/** @experimental */
export interface AgentApplicationContextOptions {
  readonly contextFactory?: ContextFactory;
  readonly contextBudget?: ContextBudget;
  readonly contextMetadata?: Readonly<Record<string, unknown>>;
  readonly incrementalInstructions?: boolean;
  readonly emergencyOverflowRecovery?: boolean;
  readonly compactionStrategy?: ContextCompactionStrategy;
  readonly autoCompactionStrategies?: readonly ContextCompactionStrategy[];
  readonly providerNativeAutoCompaction?: boolean;
}

/** @experimental */
export interface AgentApplicationPermissionOptions {
  readonly permissionPolicy?: PermissionPolicy;
  readonly permissionRuleStore?: PermissionRuleStore;
  readonly beforeToolExecute?: (execution: Parameters<ToolExecutor["execute"]>[0]) => Promise<void>;
  readonly createToolPresentation?: (
    check: PermissionCheck,
  ) => AgentToolPresentation | undefined | Promise<AgentToolPresentation | undefined>;
}

/** @experimental */
export interface AgentApplicationPluginOptions {
  readonly items?: readonly AnyPlugin[];
  readonly hookTimeoutMs?: number;
  readonly onHookError?: PluginHostOptions["onHookError"];
}

/** @experimental */
export interface AgentApplicationTracingOptions {
  readonly tracer?: Tracer;
  readonly traceAttributes?: TraceAttributes;
  readonly requestRecording?: "off" | "required";
  readonly providerBodyRecording?: boolean | undefined;
}

export type AgentApplicationSettings = AgentApplicationSessionOptions &
  AgentApplicationRuntimeOptions &
  AgentApplicationContextOptions &
  AgentApplicationPermissionOptions &
  AgentApplicationTracingOptions & {
    readonly plugins?: AgentApplicationPluginOptions["items"];
    readonly pluginHookTimeoutMs?: AgentApplicationPluginOptions["hookTimeoutMs"];
    readonly onPluginHookError?: AgentApplicationPluginOptions["onHookError"];
  };

/** @experimental */
export interface AgentApplicationFork {
  readonly sessionId: string;
  readonly positionSeq: number;
}

/** @experimental */
export interface PluginUpdateOptions {
  readonly cancelActive?: boolean;
}

/** @experimental */
export interface AgentWorkspaceForkOptions {
  readonly workspace?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

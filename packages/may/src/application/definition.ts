import { ToolRegistry, omitUndefined, resolveRunBudget, type Tool } from "../core/index.js";
import type { SessionStore } from "../session/index.js";

import { AgentApplication } from "./application.js";
import type { AgentApplicationFork, AgentApplicationSettings } from "./options.js";

type SessionBoundAgentOption = "store" | "sessionId" | "resume" | "fork" | "metadata" | "contextMetadata";

/**
 * Reusable behavior and policy for an Agent, independent of any Session.
 *
 * Tool registries are accepted through their iterable contract. The iterable
 * is consumed and snapshotted when the definition is created.
 * @experimental
 */
export type AgentDefinitionOptions = Omit<AgentApplicationSettings, SessionBoundAgentOption | "tools"> & {
  readonly tools?: Iterable<Tool>;
};

/** Infrastructure and identity that belong to one opened Agent Session.
 * @experimental
 */
export interface AgentDefinitionOpenOptions {
  readonly store: SessionStore;
  readonly sessionId?: string;
  readonly resume?: boolean;
  readonly fork?: AgentApplicationFork;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly contextMetadata?: Readonly<Record<string, unknown>>;
}

type StoredAgentDefinitionOptions = Omit<AgentApplicationSettings, SessionBoundAgentOption>;

/**
 * A reusable Agent composition that can open any number of independent
 * application lifecycles.
 *
 * The definition owns behavior (model, instructions, tools and policies),
 * while `open()` receives Session storage, identity and metadata. Stateful
 * collaborators such as a Model or ContextFactory remain caller-owned and are
 * intentionally shared when the same definition opens multiple applications.
 * @public
 */
export class AgentDefinition {
  private readonly applicationOptions: StoredAgentDefinitionOptions;

  constructor(options: AgentDefinitionOptions) {
    assertDefinitionOptions(options);
    this.applicationOptions = snapshotDefinitionOptions(options);
  }

  /** @public */
  open(options: AgentDefinitionOpenOptions): Promise<AgentApplication> {
    const {
      forkStateKeys,
      forkPluginIds,
      forkStateTransform,
      sessionHistory,
      validateSession,
      closeReason,
      contextFactory,
      contextBudget,
      incrementalInstructions,
      emergencyOverflowRecovery,
      compactionStrategy,
      autoCompactionStrategies,
      providerNativeAutoCompaction,
      permissionPolicy,
      permissionRuleStore,
      beforeToolExecute,
      createToolPresentation,
      plugins,
      pluginHookTimeoutMs,
      onPluginHookError,
      tracer,
      traceAttributes,
      requestRecording,
      providerBodyRecording,
      ...runtime
    } = this.applicationOptions;
    return AgentApplication.open({
      session: {
        store: options.store,
        ...omitUndefined({
          sessionId: options.sessionId,
          resume: options.resume,
          fork: options.fork,
          forkStateKeys,
          forkPluginIds,
          forkStateTransform,
          sessionHistory,
          validateSession,
          closeReason,
          metadata: options.metadata === undefined ? undefined : { ...options.metadata },
        }),
      },
      runtime,
      context: omitUndefined({
        contextFactory,
        contextBudget,
        contextMetadata: options.contextMetadata === undefined ? undefined : { ...options.contextMetadata },
        incrementalInstructions,
        emergencyOverflowRecovery,
        compactionStrategy,
        autoCompactionStrategies,
        providerNativeAutoCompaction,
      }),
      permissions: omitUndefined({ permissionPolicy, permissionRuleStore, beforeToolExecute, createToolPresentation }),
      plugins: omitUndefined({ items: plugins, hookTimeoutMs: pluginHookTimeoutMs, onHookError: onPluginHookError }),
      tracing: omitUndefined({ tracer, traceAttributes, requestRecording, providerBodyRecording }),
    });
  }
}

/** Define reusable Agent behavior separately from Session lifecycle inputs.
 * @public
 */
export function defineAgent(options: AgentDefinitionOptions): AgentDefinition {
  return new AgentDefinition(options);
}

function snapshotDefinitionOptions(options: AgentDefinitionOptions): StoredAgentDefinitionOptions {
  const {
    tools,
    traceAttributes,
    contextBudget,
    runBudget,
    autoCompactionStrategies,
    sessionHistory,
    plugins,
    ...rest
  } = options;

  return Object.freeze({
    ...rest,
    ...(plugins === undefined ? {} : { plugins: Object.freeze([...plugins]) }),
    ...(runBudget === undefined ? {} : { runBudget: resolveRunBudget(runBudget) }),
    ...(tools === undefined ? {} : { tools: new ToolRegistry(tools) }),
    ...(traceAttributes === undefined ? {} : { traceAttributes: Object.freeze({ ...traceAttributes }) }),
    ...(contextBudget === undefined ? {} : { contextBudget: Object.freeze({ ...contextBudget }) }),
    ...(autoCompactionStrategies === undefined
      ? {}
      : {
          autoCompactionStrategies: Object.freeze([...autoCompactionStrategies]),
        }),
    ...(sessionHistory === undefined || sessionHistory === false
      ? sessionHistory === false
        ? { sessionHistory: false as const }
        : {}
      : { sessionHistory: Object.freeze({ ...sessionHistory }) }),
  });
}

function assertDefinitionOptions(options: AgentDefinitionOptions): void {
  const candidate = options as AgentDefinitionOptions & Partial<Record<SessionBoundAgentOption, unknown>>;
  for (const name of ["store", "sessionId", "resume", "fork", "metadata", "contextMetadata"] as const) {
    if (name in candidate) {
      throw new TypeError(`Agent definition option "${name}" is Session-bound; pass it to open()`);
    }
  }
}

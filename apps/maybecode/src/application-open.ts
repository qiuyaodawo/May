import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { openLanguageServerManager, type LanguageServerManager } from "@sortedyuan/lsp-tools";
import { createMaybeCodeToolPresentation } from "./tool-presentation.js";
import type { MaybeCodeLspSettings, MaybeCodeWebSearchSettings } from "./settings.js";
import type { GitCheckpoint } from "@sortedyuan/git-workspace";
import { GitRequestController } from "./git-request.js";
import type { SkillRegistry } from "@sortedyuan/may/skills";

import { applicationServices, defineAgent, withDefaultCompactionThreshold } from "@sortedyuan/may";
import type { AgentApplication, AgentApplicationFork } from "@sortedyuan/may";
import { HISTORY_MEMORY_STATE_KEY } from "@sortedyuan/history-memory";
import {
  openCodingExecutionEnvironment,
  type CodingExecutionEnvironment,
  type CodingExecutionIsolation,
  type FetchToolOptions,
} from "@sortedyuan/coding-tools";
import type {
  ContextBudget,
  ContextCompactionStrategy,
  ContextSummarizer,
  ContextFactory,
} from "@sortedyuan/may/context";
import {
  omitUndefined,
  ToolRegistry,
  type Model,
  type Context,
  type RunBudget,
  type Tool,
  type TraceAttributes,
  type Tracer,
} from "@sortedyuan/may/core";
import type { PermissionPolicy, PermissionRuleStore } from "@sortedyuan/may/permissions";
import type { MaybeCodePermissionMode } from "./policy.js";
import type { AnyPlugin } from "@sortedyuan/may/plugin";
import type { SessionStore } from "@sortedyuan/may/session";
import { enforcePlanTool } from "./policy.js";

import { loadMaybeCodeInstructions, MaybeCodeInstructionState } from "./instructions.js";
import { createMaybeCodePlugins, type MaybeCodePluginComposition } from "./plugins/application.js";
import { createMaybeCodeInstructionsPlugin } from "./plugins/instructions.js";
import type {
  MaybeCodeApplicationOptions,
  MaybeCodeApplicationSettings,
  MaybeCodeModelUpdate,
} from "./application-options.js";
import type { MaybeCodeAgentMode } from "./agent-mode.js";

/** MaybeCode 主 Run 的默认步数上限；显式 maxSteps 覆盖该值。 */
const MAYBECODE_MAX_STEPS = 32;

interface OpenedApplication {
  readonly agentMode: MaybeCodeAgentMode;
  readonly agentModeInstructions: string;
  readonly planPath: string;
  pushGitCheckpoint(checkpoint: GitCheckpoint): void;
  restoreAgentMode(): Promise<void>;
  recordModel(runtimeOptions?: Readonly<Record<string, unknown>>): Promise<void>;
  close(): Promise<void>;
}

export type CreateMaybeCodeApplication<App extends OpenedApplication> = (
  workspace: string,
  application: AgentApplication,
  instructions: MaybeCodeInstructionState,
  createModelPlugins: (update: MaybeCodeModelUpdate) => MaybeCodePluginComposition,
  execution: CodingExecutionEnvironment,
  gitRequest: GitRequestController,
  permissionScopeId: string | undefined,
  lsp?: LanguageServerManager,
  contextSource?: () => Context | undefined,
  createAsideModel?: MaybeCodeApplicationSettings["createAsideModel"],
) => App;

export async function openMaybeCodeApplication<App extends OpenedApplication>(
  grouped: MaybeCodeApplicationOptions,
  create: CreateMaybeCodeApplication<App>,
): Promise<App> {
  const { session, runtime, context, permissions, plugins, tracing, ...workspace } = grouped;
  if (session?.store === undefined) throw new TypeError("MaybeCodeApplication requires session.store");
  const { items, ...pluginSettings } = plugins ?? {};
  const options = {
    ...workspace,
    ...session,
    ...runtime,
    ...context,
    ...permissions,
    ...pluginSettings,
    ...tracing,
    ...omitUndefined({ plugins: items }),
  };
  const storeDirectory = (options.store as { readonly directory?: string }).directory;
  const dataDirectory = options.dataDirectory ?? storeDirectory ?? join(homedir(), ".may", "maybecode");
  const workspaceKey = createHash("sha256").update(resolve(options.workspace)).digest("hex");
  const execution = await openCodingExecutionEnvironment({
    workspace: options.workspace,
    isolation: options.execution ?? { mode: "host" },
    cacheDirectory: join(dataDirectory, "cache", workspaceKey),
  });
  let opened = false;
  let lsp: LanguageServerManager | undefined;
  try {
    if (options.lsp) {
      const { servers, editDiagnostics: _editDiagnostics, ...limits } = options.lsp;
      lsp = await openLanguageServerManager({
        ...limits,
        execution,
        dataDirectory,
        servers: Object.entries(servers).map(([id, server]) => ({ id, ...server })),
      });
    }
    const product = await openWithExecution(options, create, execution, lsp);
    opened = true;
    return product;
  } finally {
    if (!opened) {
      try {
        await lsp?.close();
      } finally {
        await execution.close();
      }
    }
  }
}

async function openWithExecution<App extends OpenedApplication>(
  options: MaybeCodeApplicationSettings,
  create: CreateMaybeCodeApplication<App>,
  execution: CodingExecutionEnvironment,
  lsp?: LanguageServerManager,
): Promise<App> {
  const workspace = resolve(options.workspace);
  const configuredTools = ToolRegistry.compose(options.tools ?? [], options.additionalTools ?? []);
  const created =
    options.resume && options.sessionId && options.store.inspect
      ? (await options.store.inspect(options.sessionId))[0]
      : undefined;
  const sessionMetadata =
    options.sessionMetadata ?? (created?.type === "session.created" ? created.metadata : undefined);
  const fork = sessionMetadata?.workspaceFork as { sourceWorkspace?: string } | undefined;
  const forkOrigin = options.fork ?? (created?.type === "session.created" ? created.fork : undefined);
  const instructions = await loadMaybeCodeInstructions({
    workspace,
    ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
    ...(options.instructionsDirectory === undefined ? {} : { instructionsDirectory: options.instructionsDirectory }),
  });
  const instructionState = new MaybeCodeInstructionState(workspace, instructions);
  const initialModelInfo = options.plugins?.some((plugin) =>
    plugin.provides?.some(
      (service) => service.id === applicationServices.model.id && service.scope === applicationServices.model.scope,
    ),
  )
    ? undefined
    : options.modelInfo;

  let product: App | undefined;
  let activeContext: Context | undefined;
  const gitRequest = new GitRequestController(options.gitWorkspace);
  const createPlugins = (current: MaybeCodeApplicationSettings) =>
    createMaybeCodePlugins(
      {
        ...current,
        plugins: [
          createMaybeCodeInstructionsPlugin(instructionState, {
            workspace,
            options: current,
            agentModeInstructions: () => product?.agentModeInstructions ?? "",
            historicalBranch: forkOrigin !== undefined || fork !== undefined,
            ...omitUndefined({ historicalSource: forkOrigin?.sessionId }),
          }),
          ...(current.plugins ?? []),
        ],
        onGitCheckpoint: (checkpoint) => {
          options.onGitCheckpoint?.(checkpoint);
          if (!product) throw new Error("Git checkpoint completed before the MaybeCode application was ready");
          product.pushGitCheckpoint(checkpoint);
        },
      },
      {
        workspace,
        execution,
        ...omitUndefined({ lsp }),
        onContext: (context) => {
          activeContext = context;
        },
        gitRequest,
        planPath: () => (product?.agentMode === "plan" ? product.planPath : undefined),
        instructions: instructions.system.content,
        instructionsSource: () => instructionState.current.system.content,
        projectInstructionsSource: () => instructionState.projectInstructions(),
        prepareInstructions: () => instructionState.refreshProject(),
        ...omitUndefined({ contextBudget: withDefaultCompactionThreshold(current.contextBudget) }),
      },
    );
  const composition = createPlugins(options);
  const definition = defineAgent({
    requestRecording: options.requestRecording ?? "required",
    providerBodyRecording: options.providerBodyRecording,
    plugins: composition.plugins,
    forkStateKeys: [HISTORY_MEMORY_STATE_KEY, "maybecode.context-notes", "maybecode.model"],
    forkPluginIds: ["may.history-memory"],
    forkStateTransform: (key, value) => migrateForkSkillState(key, value, fork?.sourceWorkspace, workspace),
    tools: configuredTools,
    toolScope: { workspaceId: resolve(options.workspace) },
    beforeToolExecute: async (execution) => {
      if (product?.agentMode === "plan") {
        await enforcePlanTool(workspace, product.planPath, execution.tool.name, execution.input);
        return;
      }
      await gitRequest.beforeToolExecute(execution);
    },
    instructions: instructions.system.content,
    ...omitUndefined({
      permissionRuleStore: options.permissionRuleStore,
      tracer: options.tracer,
      runBudget: options.runBudget,
    }),
    traceAttributes: {
      ...(options.traceAttributes ?? {}),
      "may.agent.name": "maybecode",
      ...omitUndefined({
        "may.model.profile": initialModelInfo?.profile,
        "may.model.provider": initialModelInfo?.provider,
        "may.model.adapter": initialModelInfo?.adapter,
        "may.model.name": initialModelInfo?.model,
      }),
    },
    maxSteps: options.maxSteps === undefined ? MAYBECODE_MAX_STEPS : options.maxSteps,
    sessionHistory: { retrieval: true },
    createToolPresentation: (check) => createMaybeCodeToolPresentation(workspace, lsp, check),
    validateSession: (metadata) => assertWorkspace(metadata, workspace),
    closeReason: "MaybeCode is closing",
  });
  const application = await definition.open({
    store: options.store,
    metadata: { ...options.sessionMetadata, workspace },
    contextMetadata: { workspace },
    ...omitUndefined({ sessionId: options.sessionId, resume: options.resume, fork: options.fork }),
  });
  product = create(
    workspace,
    application,
    instructionState,
    (update) => {
      if (
        options.plugins?.some((plugin) =>
          plugin.provides?.some(
            (service) =>
              service.id === applicationServices.model.id && service.scope === applicationServices.model.scope,
          ),
        )
      ) {
        throw new Error("The configured Model plugin owns model selection");
      }
      const {
        model: _model,
        modelInfo: _modelInfo,
        modelRuntimeOptions: _modelRuntimeOptions,
        contextBudget: _contextBudget,
        ...base
      } = options;
      return createPlugins({ ...base, ...update });
    },
    execution,
    gitRequest,
    options.permissionRuleStore === undefined
      ? undefined
      : (options.permissionScopeId ?? `maybecode:${workspace}:main`),
    lsp,
    () => activeContext,
    options.createAsideModel,
  );
  try {
    await product.restoreAgentMode();
    await product.recordModel(options.modelRuntimeOptions);
  } catch (error) {
    await product.close();
    throw error;
  }
  return product;
}

function assertWorkspace(metadata: Readonly<Record<string, unknown>> | undefined, workspace: string): void {
  const stored = metadata?.workspace;
  if (typeof stored === "string" && normalizePath(stored) !== normalizePath(workspace)) {
    throw new Error(`Session belongs to another workspace: ${stored}`);
  }
}

function normalizePath(path: string): string {
  const normalized = resolve(path);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function migrateForkSkillState(
  key: string,
  value: unknown,
  sourceWorkspace: string | undefined,
  workspace: string,
): unknown {
  if (sourceWorkspace === undefined || normalizePath(sourceWorkspace) === normalizePath(workspace)) return value;
  const migrate = (documents: unknown): unknown => {
    if (!Array.isArray(documents)) return documents;
    return documents.map((document) => {
      if (typeof document !== "object" || document === null || typeof document.directory !== "string") return document;
      const path = relative(sourceWorkspace, document.directory);
      if (isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`)) return document;
      return { ...document, directory: resolve(workspace, path) };
    });
  };
  if (key === "may.skills.active.v1") return migrate(value);
  if (key !== "may.plugins" || typeof value !== "object" || value === null) return value;
  const state = value as {
    application: Readonly<Record<string, { value: unknown }>>;
    session: Readonly<Record<string, { value: unknown }>>;
  };
  const migrateScope = (scope: typeof state.application) =>
    Object.fromEntries(Object.entries(scope).map(([id, record]) => [id, { ...record, value: migrate(record.value) }]));
  return { ...state, application: migrateScope(state.application), session: migrateScope(state.session) };
}

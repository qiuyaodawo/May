import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  applicationHooks,
  applicationServices,
  contextBudgetFromModel,
  withDefaultCompactionThreshold,
  type AgentApplicationPermissionOptions,
} from "@sortedyuan/may";
import { definePlugin, defineService, type ServiceToken } from "@sortedyuan/may/plugin";
import { goalsService } from "@sortedyuan/goals/plugin";
import type { AutoCompactionMode } from "@sortedyuan/history-memory";
import type { ContextBudget, ContextCompactionStrategy } from "@sortedyuan/may/context";
import { omitUndefined, runtimeHooks, type Model, type Tool, type TraceAttributes } from "@sortedyuan/may/core";
import type { SkillRegistry } from "@sortedyuan/may/skills";
import { SubagentHost } from "./subagent-host.js";
import type {
  CodingExecutionEnvironment,
  FetchToolOptions,
  WorkspaceFileFeedback,
  WorkspaceFileGuard,
} from "@sortedyuan/coding-tools";
import { SharedWorkspaceFileGuard } from "./subagent-files.js";
import { withRequestBudget } from "./subagent-budget.js";
import { withSharedProgress } from "./subagent-report.js";
import { StageDelivery, stagesEnabled } from "./subagent-delivery.js";
import {
  defaultSubagentConfiguration,
  SUBAGENT_TOOL_NAMES,
  type SubagentConfiguration,
  type SubagentRole,
} from "./subagents.js";
import type { DelegationRequest } from "./delegation.js";
import type { DelegationHostBehavior } from "./subagent-types.js";

/** @experimental */
export interface DelegationAccess {
  get(): SubagentHost;
}
/** @experimental */
export const delegationService = defineService<DelegationAccess>({
  id: "may.delegation",
  version: "1.0.0",
  scope: "application",
});
/** @experimental */
export const workspaceFilesService = defineService<SharedWorkspaceFileGuard>({
  id: "may.workspace-files",
  version: "1.0.0",
  scope: "application",
});

/** @experimental */
export function createWorkspaceFilesPlugin(options: {
  readonly workspace: string;
  readonly defaultTools?: boolean;
  readonly execution?: CodingExecutionEnvironment;
  readonly fetch?: FetchToolOptions;
  readonly fileFeedback?: WorkspaceFileFeedback;
  readonly toolFactories?: Readonly<Record<string, (guard: WorkspaceFileGuard) => Tool>>;
}) {
  return definePlugin({
    id: "may.workspace-files",
    version: "1.0.0",
    scope: "application",
    provides: [workspaceFilesService],
    requires: [{ service: applicationServices.toolSources }],
    setup(context) {
      const guard = new SharedWorkspaceFileGuard(
        resolve(options.workspace),
        omitUndefined({
          execution: options.execution,
          fetch: options.fetch,
          fileFeedback: options.fileFeedback,
          toolFactories: options.toolFactories,
        }),
      );
      context.provide(workspaceFilesService, guard);
      if (options.defaultTools !== false) {
        const tools = guard.create({ names: [...SUBAGENT_TOOL_NAMES], requireRead: false }).tools;
        context.defer(
          context
            .get(applicationServices.toolSources)
            .add(() => tools, { id: context.pluginId, pluginOrder: context.pluginOrder }),
        );
      }
    },
  });
}

/** @experimental */
export interface DelegationPluginOptions extends DelegationHostBehavior {
  readonly workspace: string;
  readonly execution?: CodingExecutionEnvironment;
  readonly fetch?: FetchToolOptions;
  readonly requestRecording?: "off" | "required";
  readonly providerBodyRecording?: boolean;
  readonly configuration?: SubagentConfiguration;
  readonly dataDirectory?: string;
  readonly createRoleModel?: (role: SubagentRole) => Model | undefined;
  readonly contextBudgetFor?: (role: SubagentRole) => ContextBudget | undefined;
  readonly instructions: string;
  readonly instructionsSource?: () => string;
  readonly projectInstructionsSource?: () => string;
  readonly prepareInstructions?: () => Promise<void>;
  readonly beforeToolExecute?: AgentApplicationPermissionOptions["beforeToolExecute"];
  readonly permissionModeSource?: () => string;
  readonly skills?: SkillRegistry;
  readonly toolSource?: () => Iterable<Tool>;
  readonly externalTools?: ServiceToken<{ readonly tools: Iterable<Tool> }>;
  readonly contextBudget?: ContextBudget;
  readonly compactionStrategy?: ContextCompactionStrategy;
  readonly autoCompactionMode?: AutoCompactionMode;
  readonly maxSteps?: number | null;
  readonly traceAttributes?: TraceAttributes;
}

interface RequestState {
  readonly requests: readonly DelegationRequest[];
}

/** @experimental */
export function createDelegationPlugin(options: DelegationPluginOptions) {
  return definePlugin({
    id: "may.delegation",
    version: "1.0.0",
    scope: "application",
    provides: [delegationService],
    requires: [
      { service: applicationServices.execution },
      { service: applicationServices.history },
      { service: applicationServices.state },
      { service: applicationServices.model },
      { service: applicationServices.sessionStore },
      { service: applicationServices.permissionPolicy },
      { service: applicationServices.toolSources },
      { service: applicationServices.instructionSources },
      { service: applicationServices.modelWrappers },
      { service: workspaceFilesService },
    ],
    optional: [
      { service: goalsService },
      { service: applicationServices.tracer },
      { service: applicationServices.skills },
      ...(options.externalTools === undefined ? [] : [{ service: options.externalTools }]),
    ],
    requiresHooks: [
      applicationHooks.created,
      applicationHooks.beforeClose,
      runtimeHooks.modelBefore,
      runtimeHooks.toolBefore,
    ],
    state: { version: 1, initial: { requests: [] } },
    setup(context) {
      let host: SubagentHost | undefined;
      let delivery: { runId: string; stage: StageDelivery } | undefined;
      context.on(
        runtimeHooks.toolBefore,
        (tool, { runId }) => (delivery && delivery.runId === runId ? delivery.stage.check(tool) : tool),
        { order: 95 },
      );
      context.on(
        runtimeHooks.modelBefore,
        async (request, { runId }) => {
          const filtered = await withSharedProgress(
            request,
            options.configuration,
            host?.ledger(),
            host?.requestState()?.startedAt,
          );
          if (runId && options.configuration && stagesEnabled(options.configuration)) {
            if (delivery?.runId !== runId) delivery = { runId, stage: new StageDelivery() };
            delivery.stage.restrict(request, filtered);
          }
          return filtered;
        },
        { order: 95 },
      );
      context.defer(
        context.get(applicationServices.modelWrappers).add((model) => withRequestBudget(model, () => host?.ledger()), {
          id: context.pluginId,
          order: 20,
          pluginOrder: context.pluginOrder,
        }),
      );
      context.defer(
        context
          .get(applicationServices.toolSources)
          .add(() => host?.tools() ?? [], { id: context.pluginId, pluginOrder: context.pluginOrder }),
      );
      context.defer(
        context
          .get(applicationServices.instructionSources)
          .add(() => host?.instructions() ?? "", { id: context.pluginId, order: 20, pluginOrder: context.pluginOrder }),
      );
      context.provide(delegationService, {
        get() {
          if (host === undefined) throw new Error("Delegation is unavailable before application creation");
          return host;
        },
      });
      context.defer(async () => {
        await host?.close();
      });
      context.on(
        applicationHooks.created,
        async () => {
          const application = context.get(applicationServices.execution).get();
          const history = context.get(applicationServices.history).get();
          const state = context.get(applicationServices.state).get();
          const skills = options.skills ?? context.optional(applicationServices.skills)?.registry;
          const store = context.get(applicationServices.sessionStore);
          const rawModel = context.get(applicationServices.model);
          const goals = context.optional(goalsService);
          const wrapChildModel = (model: Model) => goals?.wrapModel(model, { includeInstructions: false }) ?? model;
          const model = wrapChildModel(rawModel);
          const externalTools =
            options.externalTools === undefined ? undefined : context.optional(options.externalTools);
          const contextBudget = withDefaultCompactionThreshold(options.contextBudget ?? contextBudgetFromModel(model));
          const createRoleModel = options.createRoleModel;
          host = new SubagentHost({
            configuration: options.configuration ?? defaultSubagentConfiguration(),
            workspace: resolve(options.workspace),
            dataDirectory:
              options.dataDirectory ??
              (store.directory === undefined ? join(homedir(), ".may") : dirname(store.directory)),
            sessionId: application.sessionId,
            application,
            store,
            model,
            requestRecording: options.requestRecording ?? "required",
            providerBodyRecording: options.providerBodyRecording ?? false,
            instructions: options.instructions,
            permissionPolicy: context.get(applicationServices.permissionPolicy),
            fileGuard: context.get(workspaceFilesService),
            autoCompactionMode: options.autoCompactionMode ?? "prune-summary",
            ...omitUndefined({
              execution: options.execution,
              fetch: options.fetch,
              closingMessage: options.closingMessage,
              recoveryHint: options.recoveryHint,
              agentName: options.agentName,
              version: options.version,
              instructionsSource: options.instructionsSource,
              projectInstructionsSource: options.projectInstructionsSource,
              prepareInstructions: options.prepareInstructions,
              permissionModeSource: options.permissionModeSource,
              beforeToolExecute: options.beforeToolExecute,
              contextBudgetFor: options.contextBudgetFor,
              skills,
              contextBudget,
              compactionStrategy: options.compactionStrategy,
              maxSteps: options.maxSteps,
              tracer: context.optional(applicationServices.tracer),
              traceAttributes: options.traceAttributes,
            }),
            ...(createRoleModel === undefined
              ? {}
              : {
                  createRoleModel: (role) => {
                    const selected = createRoleModel(role);
                    return selected === undefined ? undefined : wrapChildModel(selected);
                  },
                }),
            ...(options.toolSource === undefined && externalTools === undefined
              ? {}
              : {
                  toolSource: () => [...(options.toolSource?.() ?? []), ...(externalTools?.tools ?? [])],
                }),
            loadRequests: async () => {
              const saved = context.state.get<RequestState>().requests;
              if (saved.length > 0) return saved;
              const event = [...(await history.history())]
                .reverse()
                .find((item) => item.type === "state.updated" && item.key === "may.subagents");
              if (event?.type !== "state.updated") return [];
              const value = event.value as { version?: unknown; requests?: unknown };
              if (value.version !== 1 || !Array.isArray(value.requests))
                throw new TypeError("Unsupported delegation request state");
              return value.requests as DelegationRequest[];
            },
            saveRequests: async (requests) => {
              const saved = requests.slice(0, 16);
              await context.state.set({ requests: saved });
              await state.recordState("may.subagents", { version: 1, requests: saved });
            },
          });
          await host.initialize();
        },
        { order: 10 },
      );
      context.on(
        applicationHooks.beforeClose,
        async () => {
          await host?.close();
        },
        { order: 20 },
      );
    },
  });
}

import { admissionFor } from "./subagent-admission.js";
import { ChildStop } from "./subagent-stop.js";
import { applicationHooks, applicationServices, defineAgent } from "@sortedyuan/may";
import { definePlugin } from "@sortedyuan/may/plugin";
import {
  InMemoryContextFactory,
  ModelContextCompactionStrategy,
  PruneOldToolResultsStrategy,
  SummaryTailStrategy,
  type ContextCompactionStrategy,
} from "@sortedyuan/may/context";
import { MayError, omitUndefined, runtimeHooks, resolveRunBudget, type Model, type Tool } from "@sortedyuan/may/core";
import { codingRuntimeInstructions, getShellToolInfo, DEFAULT_SHELL_TIMEOUT_MS } from "@sortedyuan/coding-tools";
import { createApplicationAgent, type CoordinationAgent, type CoordinationTask } from "../index.js";
import { subagentInstructions } from "./subagent-instructions.js";
import { siblingInstructions } from "./subagent-messaging.js";
import type { SharedWorkspaceFileGuard } from "./subagent-files.js";
import { withRequestBudget } from "./subagent-budget.js";
import {
  HistoryReferenceMemory,
  createModelContextSummarizer,
  type AutoCompactionMode,
} from "@sortedyuan/history-memory";
import type { SubagentRole } from "./subagents.js";
import { SUBAGENT_DEFAULT_MAX_STEPS } from "./subagents.js";
import { SUBAGENT_VERSION } from "./subagent-constants.js";
import type { SubagentHostOptions } from "./subagent-types.js";
import type { SubagentRequest } from "./subagent-request.js";
import { progressTool } from "./subagent-tools.js";
import { StageDelivery, stagesEnabled } from "./subagent-delivery.js";
import { withSharedProgress } from "./subagent-report.js";

/** 主会话与子 Agent 共用的自动压缩链构造。 */
function automaticCompactionStrategies(
  mode: AutoCompactionMode,
  summary: ContextCompactionStrategy,
  historyReference: ContextCompactionStrategy,
  native: ContextCompactionStrategy | undefined,
): readonly ContextCompactionStrategy[] {
  switch (mode) {
    case "prune-summary":
      return [new PruneOldToolResultsStrategy(), summary];
    case "history-reference":
      return [historyReference];
    case "provider-native":
      if (native === undefined) throw new Error("This model does not support provider-native context compaction");
      return [native];
    default:
      throw new Error(`Unknown automatic compaction mode: ${String(mode)}`);
  }
}

export interface ChildAgentHost {
  readonly options: SubagentHostOptions;
  readonly fileGuard: SharedWorkspaceFileGuard;
  readonly activeRequest: () => SubagentRequest | undefined;
  readonly roleModel: (role: SubagentRole) => Model;
  readonly depthOf: (task: CoordinationTask) => number;
}

export function createChildAgent(role: SubagentRole, host: ChildAgentHost): CoordinationAgent {
  const options = host.options;
  const version = options.version ?? SUBAGENT_VERSION;
  const stages = stagesEnabled(options.configuration);
  const scheduling = options.configuration.scheduling;
  const memories = new Map<string, HistoryReferenceMemory>();
  const stops = new Map<string, ChildStop>();
  const scoped = createApplicationAgent({
    version,
    store: options.store,
    delegation: role.delegateTo.length > 0,
    messaging: role.messaging === true,
    partialResults: stages,
    delegationOptions: omitUndefined({
      agents: role.delegateTo,
      waitPolicy: stages ? (scheduling?.waitPolicy ?? "all") : undefined,
      batchWindowMs: scheduling?.batchWindowMs,
    }),
    onOpen: (application, execution) => {
      const memory = memories.get(execution.task.sessionId);
      if (memory === undefined) throw new Error(`Missing history memory for session ${execution.task.sessionId}`);
      memory.attach(application);
    },
    definition: ({ tools, execution }) => {
      const request = host.activeRequest();
      if (request === undefined) throw new Error("The sub-agent request is no longer active");
      const coding = role.tools;
      // Keep read versions across a wait. A new stage must validate its files again.
      const continued = execution.task.continuations?.some((entry) => entry.turn === execution.task.turn);
      const files =
        (continued ? undefined : request.guard(execution.task.id)) ??
        host.fileGuard.create(
          omitUndefined({
            names: coding,
            requireRead: true,
            files: execution.task.files,
          }),
        );
      const contextBudget =
        role.model === undefined ? options.contextBudget : (options.contextBudgetFor?.(role) ?? options.contextBudget);
      const roleBudget = resolveRunBudget(
        resolveRunBudget(role.runBudget, options.configuration.runBudget),
        request.report.childTimeBudget(),
      );
      // 角色预算与子 Agent 预算取较小值；都省略 maxSteps 时依次回退到宿主 options.maxSteps 与子 Agent 默认值。
      const maxSteps =
        roleBudget.maxSteps ?? (options.maxSteps === undefined ? SUBAGENT_DEFAULT_MAX_STEPS : options.maxSteps);
      const delivery = stages ? new StageDelivery(role.budget ?? options.configuration.defaultBudget) : undefined;
      const stop = stops.get(execution.task.sessionId);
      const maxDepthReached = host.depthOf(execution.task) >= options.configuration.limits.maxDepth;
      // Stop foreground commands while the Run can still record a definite outcome.
      // Check at execution, since permission approval may consume most of the time.
      const reserve = options.configuration.reserveMainDurationMs ?? 0;
      const cleanupMs = Math.min(10_000, Math.floor((roleBudget.maxDurationMs ?? 0) / 10));
      let deadline = Infinity;
      const timeLeft = () => Math.min(deadline - performance.now(), request.report.remainingMs - reserve);
      const childModel = withRequestBudget(
        host.roleModel(role),
        () => {
          if (reserve && timeLeft() <= cleanupMs)
            throw new MayError(
              "DELIVERY_RESERVE_DURATION",
              "Child Run closing for final delivery. Inspect recorded progress and files.",
            );
          return request.ledger;
        },
        execution.task.id,
      );
      const memory = new HistoryReferenceMemory(options.autoCompactionMode === "history-reference");
      memories.set(execution.task.sessionId, memory);
      const summary = new SummaryTailStrategy({ summarizer: createModelContextSummarizer(childModel) });
      request.registerGuard(execution.task.id, files);
      const fileTools = files.tools.map<Tool>((tool) => {
        if (!reserve || tool.name !== "shell" || !getShellToolInfo(tool)) return tool;
        return {
          ...tool,
          async execute(input, context) {
            const available = Math.floor(timeLeft()) - cleanupMs;
            if (available <= 0) throw new Error("Shell not started. Child Run is closing for final delivery.");
            if (!input || typeof input !== "object") return tool.execute(input, context);
            const requested =
              "timeoutMs" in input && typeof input.timeoutMs === "number" ? input.timeoutMs : DEFAULT_SHELL_TIMEOUT_MS;
            return tool.execute({ ...input, timeoutMs: Math.min(requested, available) }, context);
          },
        };
      });
      const childTools = [
        ...fileTools,
        ...tools.filter(
          (tool) =>
            !maxDepthReached ||
            tool.name === "submit_result" ||
            (role.messaging === true && (tool.name === "send_message" || tool.name === "wait_for_messages")),
        ),
        ...memory.tools(),
        progressTool(request, execution.task.id),
      ];
      const childInstructions = definePlugin({
        id: "may.delegation.child-instructions",
        version: "1.0.0",
        requires: [
          { service: applicationServices.instructionSources },
          { service: applicationServices.toolSources },
          { service: applicationServices.contextWrappers },
        ],
        optional: [{ service: applicationServices.tools }],
        requiresHooks: [
          runtimeHooks.runBefore,
          applicationHooks.inputReceived,
          runtimeHooks.modelBefore,
          runtimeHooks.modelAfter,
          runtimeHooks.toolBefore,
        ],
        async setup(context) {
          if (stop) context.on(runtimeHooks.modelAfter, () => stop.afterModel(), { order: -100 });
          if (delivery) context.on(runtimeHooks.toolBefore, (tool) => delivery.check(tool), { order: 95 });
          context.on(
            runtimeHooks.modelBefore,
            async (input, { budget }) => {
              if (reserve && budget?.remaining.durationMs !== undefined) {
                deadline = performance.now() + budget.remaining.durationMs;
              }
              const staged = delivery?.before(input, budget) ?? input;
              const shared = await withSharedProgress(
                staged,
                options.configuration,
                request.ledger,
                request.state?.startedAt,
                budget,
                execution.task.id,
              );
              delivery?.restrict(staged, shared);
              stop?.beforeModel();
              return shared;
            },
            { order: 95 },
          );
          const sources = context.get(applicationServices.instructionSources);
          const registration = { pluginOrder: context.pluginOrder };
          const sessionOrigin =
            (await options.store.read(execution.task.sessionId)).length > 0 ? "resumed session" : "new session";
          context.defer(
            context.get(applicationServices.contextWrappers).add(
              (factory) => ({
                create: async (current) => {
                  const { measurement: _measurement, ...options } = current;
                  return factory.create(options);
                },
              }),
              { ...registration, id: context.pluginId, order: -100 },
            ),
          );
          context.defer(
            sources.add(
              () => {
                const shell = [
                  ...childTools,
                  ...context.get(applicationServices.toolSources).snapshot(),
                  ...(context.optional(applicationServices.tools) ?? []),
                ]
                  .map(getShellToolInfo)
                  .find((info) => info !== undefined);
                return (
                  "# Current environment\n\n" +
                  codingRuntimeInstructions(
                    omitUndefined({
                      workspace: options.workspace,
                      execution: options.execution?.isolation,
                      shell,
                      agentRole: "sub-agent",
                      assignedRole: role.name,
                      parentTask: execution.task.parentTaskId ?? execution.task.id,
                      sessionOrigin,
                      permissionMode: options.permissionModeSource?.(),
                    }),
                  )
                );
              },
              { ...registration, id: `${context.pluginId}.environment`, order: -80 },
            ),
          );
          if (options.projectInstructionsSource !== undefined) {
            context.defer(
              sources.add(options.projectInstructionsSource, {
                ...registration,
                id: `${context.pluginId}.project`,
                order: -60,
              }),
            );
          }
          context.defer(
            sources.add(
              () => "# Tool use\n\nUse the available tools according to their descriptions and parameter schemas.",
              {
                ...registration,
                id: `${context.pluginId}.tools`,
                order: -40,
              },
            ),
          );
          context.defer(
            sources.add(
              () =>
                subagentInstructions({
                  base: "",
                  configuration: options.configuration,
                  role,
                  workspace: options.workspace,
                  files: execution.task.files ?? [],
                  maxDepthReached,
                }) +
                (stages
                  ? "\nUse submit_result alone to return a resumable partial result. Identify the evidence, files and what remains. Re-read existing files after resuming. Never repeat an uncertain side effect."
                  : ""),
              { ...registration, id: `${context.pluginId}.assignment`, order: 20 },
            ),
          );
          if (role.messaging === true) {
            const instructions = siblingInstructions(
              options.configuration,
              execution.task,
              request.runtime?.snapshot().tasks ?? [],
            );
            context.defer(
              sources.add(() => instructions, {
                ...registration,
                id: `${context.pluginId}.peers`,
                order: 30,
              }),
            );
          }
          context.defer(
            sources.add(() => memory.instructions(), {
              ...registration,
              id: `${context.pluginId}.continuity`,
              order: 60,
            }),
          );
          const prepareInstructions = options.prepareInstructions;
          if (prepareInstructions !== undefined) {
            context.on(runtimeHooks.runBefore, () => prepareInstructions.call(options), { order: -100 });
            context.on(applicationHooks.inputReceived, () => prepareInstructions.call(options), { order: -100 });
          }
        },
      });
      return defineAgent({
        requestRecording: options.requestRecording,
        providerBodyRecording: options.providerBodyRecording,
        model: childModel,
        plugins: [childInstructions],
        tools: childTools,
        toolScope: { workspaceId: options.workspace },
        ...omitUndefined({
          beforeToolExecute: options.beforeToolExecute,
          skills: options.skills,
          contextBudget,
          compactionStrategy: options.compactionStrategy,
          tracer: options.tracer,
        }),
        toolSource: () => [...(options.toolSource?.() ?? [])],
        instructions: options.instructionsSource?.() ?? options.instructions,
        permissionPolicy: options.permissionPolicy,
        sessionHistory: { retrieval: true },
        contextFactory: memory.wrap(new InMemoryContextFactory(), { includeInstructions: false }),
        autoCompactionStrategies: automaticCompactionStrategies(
          options.autoCompactionMode,
          summary,
          memory.strategy,
          childModel.contextCompactor === undefined
            ? undefined
            : new ModelContextCompactionStrategy(childModel.contextCompactor),
        ),
        maxSteps,
        runBudget: roleBudget,
        traceAttributes: {
          ...(options.traceAttributes ?? {}),
          "may.agent.name": options.agentName ?? "may-subagent",
          "may.task.role": role.name,
        },
        closeReason: "Sub-agent Session is closing",
      });
    },
  });
  return {
    version,
    async execute(execution, context) {
      try {
        const request = host.activeRequest();
        if (!request) throw new Error("The sub-agent request is no longer active");
        const stop = stages ? new ChildStop(context.signal, request) : undefined;
        if (stop) stops.set(execution.task.sessionId, stop);
        const guarded = admissionFor(request.ledger).bind(context, execution.task.id);
        const output = await scoped.execute(execution, stop ? { ...guarded, signal: stop.signal } : guarded);
        if ("yielded" in output) return output;
        const note = host.activeRequest()?.guard(execution.task.id)?.note() ?? "";
        return note === "" ? output : { ...output, text: `${output.text}${note}` };
      } finally {
        memories.delete(execution.task.sessionId);
        stops.get(execution.task.sessionId)?.close();
        stops.delete(execution.task.sessionId);
      }
    },
    async recover(execution) {
      const outcome = await scoped.recover(execution);
      const request = host.activeRequest();
      if (request === undefined || (outcome.status !== "failed" && outcome.status !== "cancelled")) return outcome;
      const id = execution.task.id;
      return { ...outcome, detail: request.report.annotate(id, outcome.detail, request.guard(id)?.note() ?? "") };
    },
    steer: async (execution, inputId, input) => (await scoped.steer?.(execution, inputId, input)) ?? false,
    resolveApproval: async (sessionId, requestId, decision) =>
      (await scoped.resolveApproval?.(sessionId, requestId, decision)) ?? false,
  };
}

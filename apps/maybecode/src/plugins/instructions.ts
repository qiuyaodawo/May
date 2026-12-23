import { applicationHooks, applicationServices } from "@sortedyuan/may";
import { hasPendingServerToolInteraction, runtimeHooks, ToolRegistry, type HookContext } from "@sortedyuan/may/core";
import { definePlugin } from "@sortedyuan/may/plugin";
import { MaybeCodeInstructionState } from "../instructions.js";
import { inDeliveryWindow, lastRequest, withRunProgress } from "../delivery-budget.js";
import { maybeCodeRuntimeInstructions, type MaybeCodeRuntimeEnvironment } from "../runtime-instructions.js";

export function createMaybeCodeInstructionsPlugin(
  state: MaybeCodeInstructionState,
  environment: MaybeCodeRuntimeEnvironment,
) {
  return definePlugin({
    id: "maybecode.instructions",
    version: "1.0.0",
    scope: "application",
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
      runtimeHooks.toolBefore,
      runtimeHooks.runEnded,
      runtimeHooks.runFailed,
    ],
    setup(context) {
      const sources = context.get(applicationServices.instructionSources);
      const catalog = context.get(applicationServices.toolSources);
      const registration = { pluginOrder: context.pluginOrder };
      if (environment.options.budgetAwareness !== false) {
        const finishing = new Map<string, boolean>();
        context.on(
          runtimeHooks.modelBefore,
          (request, { budget, runId }) => {
            if (runId && budget && inDeliveryWindow(budget) && !hasPendingServerToolInteraction(request.messages))
              finishing.set(runId, lastRequest(budget));
            return withRunProgress(request, budget);
          },
          { order: 90 },
        );
        context.on(
          runtimeHooks.toolBefore,
          (tool, { runId }) => {
            if (!runId || !finishing.has(runId) || tool.denyReason !== undefined) return tool;
            const name = tool.toolName ?? tool.call.name;
            const startingJob =
              name === "shell_job" &&
              typeof tool.input === "object" &&
              tool.input !== null &&
              "action" in tool.input &&
              tool.input.action === "start";
            return finishing.get(runId) ||
              name === "delegate_tasks" ||
              name === "continue_delegated_task" ||
              startingJob
              ? { ...tool, denyReason: "Run budget reserved for delivery. Check existing work and finish locally." }
              : tool;
          },
          { order: 90 },
        );
        const clear = (_: unknown, { runId }: HookContext) => {
          if (runId) finishing.delete(runId);
        };
        context.on(runtimeHooks.runEnded, clear);
        context.on(runtimeHooks.runFailed, clear);
      }
      if (environment.options.delivery !== false) {
        context.defer(
          sources.add(
            () =>
              "# Delivery\n\nFor requested artifacts, write a valid first version early. When a candidate improves, update the requested files immediately and verify them from disk. Keep experiments separate. Preserve a known good version before risky changes. Never leave the best result only in scratch files or a worker session.",
            { ...registration, id: `${context.pluginId}.delivery`, order: -35 },
          ),
        );
      }
      context.defer(
        context.get(applicationServices.contextWrappers).add(
          (factory) => ({
            create: async (options) => {
              const { measurement: _measurement, ...current } = options;
              return factory.create(current);
            },
          }),
          { ...registration, id: context.pluginId, order: -100 },
        ),
      );
      const runtimeInstructions = () =>
        maybeCodeRuntimeInstructions(
          environment,
          ToolRegistry.compose(catalog.snapshot(), context.optional(applicationServices.tools) ?? []),
        );
      state.runtimeInstructions = runtimeInstructions;
      context.defer(() => {
        state.runtimeInstructions = undefined;
      });
      context.defer(
        sources.add(() => "# Current environment\n\n" + runtimeInstructions(), {
          ...registration,
          id: `${context.pluginId}.environment`,
          order: -80,
        }),
      );
      context.defer(
        sources.add(() => environment.agentModeInstructions?.() ?? "", {
          ...registration,
          id: `${context.pluginId}.mode`,
          order: -20,
        }),
      );
      context.defer(
        sources.add(() => state.projectInstructions(), {
          ...registration,
          id: `${context.pluginId}.project`,
          order: -60,
        }),
      );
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
      context.on(runtimeHooks.runBefore, () => state.refreshProject(), { order: -100 });
      context.on(applicationHooks.inputReceived, () => state.refreshProject(), { order: -100 });
    },
  });
}

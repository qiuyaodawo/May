import { applicationServices } from "@sortedyuan/may";
import { runtimeHooks, type HookContext } from "@sortedyuan/may/core";
import { definePlugin } from "@sortedyuan/may/plugin";
import { createShellJobTool, type CodingExecutionEnvironment } from "@sortedyuan/coding-tools";

export function createShellJobsPlugin(cwd: string, execution: CodingExecutionEnvironment) {
  return definePlugin({
    id: "maybecode.shell-jobs",
    version: "1.0.0",
    scope: "application",
    requires: [{ service: applicationServices.toolSources }],
    requiresHooks: [runtimeHooks.runEnded, runtimeHooks.runFailed],
    setup(context) {
      const jobs = createShellJobTool({ cwd, execution });
      context.defer(() => jobs.close());
      context.defer(
        context.get(applicationServices.toolSources).add(() => [jobs], {
          id: context.pluginId,
          pluginOrder: context.pluginOrder,
        }),
      );
      const stop = async (_: unknown, { runId }: HookContext) => {
        if (runId !== undefined) await jobs.closeRun(runId);
      };
      context.on(runtimeHooks.runEnded, stop, { order: -100 });
      context.on(runtimeHooks.runFailed, stop, { order: -100 });
    },
  });
}

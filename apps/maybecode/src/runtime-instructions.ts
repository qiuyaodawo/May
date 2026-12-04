import { codingRuntimeInstructions, getShellToolInfo } from "@sortedyuan/coding-tools";
import { omitUndefined, type Tool } from "@sortedyuan/may/core";
import type { MaybeCodeApplicationSettings } from "./application-options.js";

export interface MaybeCodeRuntimeEnvironment {
  readonly workspace: string;
  readonly options: MaybeCodeApplicationSettings;
  readonly historicalSource?: string;
  readonly historicalBranch: boolean;
  readonly agentModeInstructions?: () => string;
}

export function maybeCodeRuntimeInstructions(environment: MaybeCodeRuntimeEnvironment, tools: Iterable<Tool>): string {
  const { workspace, options } = environment;
  const shell = [...tools].map(getShellToolInfo).find((info) => info !== undefined);
  return codingRuntimeInstructions(
    omitUndefined({
      workspace,
      execution: options.execution,
      shell,
      agentRole: "main agent",
      sessionOrigin: environment.historicalBranch
        ? "historical branch"
        : options.resume
          ? "resumed session"
          : "new session",
      permissionMode: options.gitWorkspace?.readOnly
        ? "read-only"
        : (options.permissionModeSource?.() ?? (options.permissionPolicy ? "custom" : "default")),
      historicalSource: environment.historicalSource,
    }),
  );
}

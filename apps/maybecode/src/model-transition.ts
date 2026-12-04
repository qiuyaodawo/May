import { omitUndefined } from "@sortedyuan/may/core";
import type { MaybeCodeModelInfo, MaybeCodeReasoningEffortState } from "./controller.js";
import { MaybeCodeUsageError } from "./errors.js";
import type { MaybeCodeModelConfiguration } from "./workspace-options.js";
import type { ActiveWorkspaceOptions } from "./workspace-state.js";

export function unknownReasoningEffort(): MaybeCodeReasoningEffortState {
  return {
    status: "unknown",
    source: "unknown",
    efforts: [],
    overridden: false,
  };
}

export function withModelConfiguration(
  options: ActiveWorkspaceOptions,
  configuration: MaybeCodeModelConfiguration,
  runtimeOptions?: Readonly<Record<string, unknown>>,
): ActiveWorkspaceOptions {
  const { model: _model, modelInfo: _modelInfo, contextBudget: _contextBudget, ...unchanged } = options;
  return {
    ...unchanged,
    model: configuration.model,
    modelInfo: configuration.modelInfo,
    modelRuntimeOptions: runtimeOptions ?? configuredModelOptions(options, configuration.modelInfo.profile),
    ...(configuration.contextBudget === undefined ? {} : { contextBudget: configuration.contextBudget }),
  };
}

export function configuredModelOptions(
  options: ActiveWorkspaceOptions,
  profile: string | undefined,
): Readonly<Record<string, unknown>> {
  return omitUndefined({
    webSearch: options.webSearch === false ? false : undefined,
    reasoningEffort: options.modelProfiles?.find((item) => item.name === profile)?.reasoningEffort,
  });
}

export function readHistoricalModel(
  value: unknown,
): MaybeCodeModelInfo & { readonly runtimeOptions: Readonly<Record<string, unknown>> } {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new MaybeCodeUsageError("Historical model identity is invalid");
  const { provider, model, profile, adapter, runtimeOptions } = value as Record<string, unknown>;
  if (typeof provider !== "string" || !provider) throw new MaybeCodeUsageError("Historical model provider is invalid");
  if (typeof model !== "string" || !model) throw new MaybeCodeUsageError("Historical model model is invalid");
  if (profile !== undefined && typeof profile !== "string")
    throw new MaybeCodeUsageError("Historical model profile is invalid");
  if (adapter !== undefined && typeof adapter !== "string")
    throw new MaybeCodeUsageError("Historical model adapter is invalid");
  if (!runtimeOptions || typeof runtimeOptions !== "object" || Array.isArray(runtimeOptions))
    throw new MaybeCodeUsageError("Historical model options are invalid");
  return { provider, model, runtimeOptions: { ...runtimeOptions }, ...omitUndefined({ profile, adapter }) };
}

export function assertHistoricalModel(saved: MaybeCodeModelInfo, current: MaybeCodeModelInfo | undefined): void {
  if (
    !current ||
    saved.provider !== current.provider ||
    saved.model !== current.model ||
    saved.adapter !== current.adapter
  ) {
    throw new MaybeCodeUsageError(
      "The selected history position requires its original provider, model and adapter configuration",
    );
  }
}

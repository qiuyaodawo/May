import type { MayConfig } from "@sortedyuan/config";
import type { Model } from "@sortedyuan/may/core";
import {
  createBuiltinProviderAdapterRegistry,
  createBuiltinProviderModel,
  type ProviderAdapterRegistry,
  ProviderConfigurationError,
  ProviderAdapterRegistryError,
  selectProviderModel,
  type ProviderModelSelection,
  type ModelProfileSelector,
} from "@sortedyuan/providers";

import { searchStatus } from "./search.js";
import type { MaybeCodeSettings } from "./settings.js";
import { MaybeCodeConfigError } from "./errors.js";

export type MaybeCodeModelSelector = ModelProfileSelector;
export type SelectedMaybeCodeModel = ProviderModelSelection;

export function selectMaybeCodeModel(config: MayConfig, selector: MaybeCodeModelSelector = {}): SelectedMaybeCodeModel {
  try {
    const selection = selectProviderModel(config, selector);
    return selection.adapter === "anthropic-messages"
      ? {
          ...selection,
          options: { promptCaching: { ttl: "5m", cacheInstructions: true }, ...selection.options },
        }
      : selection;
  } catch (error) {
    if (error instanceof ProviderConfigurationError) {
      throw new MaybeCodeConfigError(error.message, { cause: error });
    }
    throw error;
  }
}

export function createMaybeCodeModel(selection: SelectedMaybeCodeModel, registry?: ProviderAdapterRegistry): Model {
  try {
    return registry === undefined ? createBuiltinProviderModel(selection) : registry.create(selection);
  } catch (error) {
    if (error instanceof ProviderAdapterRegistryError) {
      throw new MaybeCodeConfigError(error.message, { cause: error });
    }
    throw error;
  }
}

export function createMaybeCodeAdapterRegistry(): ProviderAdapterRegistry {
  return createBuiltinProviderAdapterRegistry();
}

export function configuredModelProfiles(config: MayConfig, settings: MaybeCodeSettings) {
  return Object.entries(config.models).map(([name, profile]) => {
    const provider = config.providers[profile.provider];
    if (provider === undefined || !Object.hasOwn(config.providers, profile.provider)) {
      throw new MaybeCodeConfigError(`Unknown provider "${profile.provider}"`);
    }
    const reasoningEffort = {
      ...(provider.options ?? {}),
      ...(profile.options ?? {}),
    }.reasoningEffort;
    return {
      name,
      provider: profile.provider,
      adapter: profile.adapter ?? provider.adapter,
      model: profile.model,
      isDefault: config.defaultModel === name,
      searchStatus: searchStatus(
        settings.webSearch,
        profile.adapter ?? provider.adapter,
        { ...provider.options, ...profile.options },
        profile.model,
      ),
      ...(typeof reasoningEffort === "string" ? { reasoningEffort } : {}),
    };
  });
}

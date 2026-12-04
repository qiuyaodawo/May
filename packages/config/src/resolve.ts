import { omitUndefined } from "@sortedyuan/may/core";
import { MayConfigResolutionError } from "./errors.js";
import type { MayConfig, ProviderConfig, ResolvedModelProfile, ResolveProviderOptions } from "./types.js";

/** @experimental */
export function resolveProviderConfig(
  config: MayConfig,
  name: string,
  options: ResolveProviderOptions = {},
): ProviderConfig {
  const provider = config.providers[name];
  if (provider === undefined || !Object.hasOwn(config.providers, name)) {
    throw new MayConfigResolutionError(`Unknown provider "${name}"`);
  }

  if (provider.apiKeyEnv !== undefined) {
    const env = options.env ?? process.env;
    const apiKey = env[provider.apiKeyEnv];
    if (apiKey === undefined || apiKey.trim() === "") {
      throw new MayConfigResolutionError(`Provider "${name}" requires environment variable ${provider.apiKeyEnv}`);
    }
    return { ...provider, apiKey };
  }
  return { ...provider };
}

/** @experimental */
export function resolveModelProfile(
  config: MayConfig,
  name?: string,
  options: ResolveProviderOptions = {},
): ResolvedModelProfile {
  const profileName = name ?? config.defaultModel;
  if (profileName === undefined) {
    throw new MayConfigResolutionError("No model was selected and defaultModel is not configured");
  }

  const profile = config.models[profileName];
  if (profile === undefined || !Object.hasOwn(config.models, profileName)) {
    throw new MayConfigResolutionError(`Unknown model "${profileName}"`);
  }
  const providerConfig = resolveProviderConfig(config, profile.provider, options);
  return omitUndefined({
    name: profileName,
    provider: profile.provider,
    adapter: profile.adapter ?? providerConfig.adapter,
    model: profile.model,
    contextWindowTokens: profile.contextWindowTokens,
    maxOutputTokens: profile.maxOutputTokens,
    options: {
      ...(providerConfig.options ?? {}),
      ...(profile.options ?? {}),
    },
    capabilities: profile.capabilities,
    providerConfig,
  });
}

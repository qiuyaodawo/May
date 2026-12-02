import { AnthropicModel, type AnthropicModelOptions, type AnthropicThinkingConfig } from "./anthropic/index.js";
import { DeepSeekModel, type DeepSeekModelOptions } from "./deepseek/index.js";
import { KimiModel, type KimiModelOptions, type KimiThinkingConfig } from "./kimi/index.js";
import { OpenAIResponsesModel, type OpenAIReasoningSummary, type OpenAIResponsesModelOptions } from "./openai/index.js";
import { OpenAIChatCompletionsModel, type OpenAIChatCompletionsModelOptions } from "./openai-compatible/index.js";
import { ZhipuModel, type ZhipuModelOptions } from "./zhipu/index.js";
import { omitUndefined, type Model } from "@sortedyuan/may/core";
import { GeminiModel, type GeminiModelOptions } from "./gemini/index.js";

import { ProviderConfigurationError } from "./errors.js";
import { normalizeBaseURL } from "./http.js";
import { selectionWebSearch, validateWebSearch } from "./web-search.js";
import {
  attachModelLimits,
  modelOption,
  optionField,
  optionalBoolean,
  optionalEnum,
  optionalPositiveInteger,
  optionalString,
  providerField,
  requiredString,
  requireRecord,
  tuningOption,
} from "./options.js";
import { ProviderAdapterRegistry } from "./registry.js";
import type { CapabilityValidatedModelOptions } from "./capability-validated-model.js";
import { createModelCapabilityResolver } from "./capabilities.js";
import type { ProviderAdapterFactory, ProviderModelSelection } from "./types.js";

const OPENAI_REASONING_SUMMARIES = new Set<OpenAIReasoningSummary>(["auto", "concise", "detailed"]);
const THINKING_TYPES = new Set(["enabled", "disabled"] as const);
const ANTHROPIC_THINKING_TYPES = new Set(["enabled", "adaptive", "disabled"] as const);
const THINKING_DISPLAYS = new Set(["summarized", "omitted"] as const);
const ANTHROPIC_CACHE_TTLS = new Set(["5m", "1h"] as const);

/** @experimental */
export interface BuiltinProviderAdapterRegistryOptions extends CapabilityValidatedModelOptions {
  readonly fetch?: typeof globalThis.fetch;
}

/** @experimental */
export function createBuiltinProviderAdapterRegistry(
  options: BuiltinProviderAdapterRegistryOptions = {},
): ProviderAdapterRegistry {
  const registry = new ProviderAdapterRegistry({
    ...options,
    validateRequests: true,
    resolver: options.resolver ?? createModelCapabilityResolver(omitUndefined({ fetch: options.fetch })),
  });
  const zhipu = factory((selection) => createZhipuModel(selection, options));
  registry
    .register(
      "google-gemini",
      factory((selection) => createGeminiModel(selection, options)),
    )
    .register(
      "deepseek-chat",
      factory((selection) => createDeepSeekModel(selection, options)),
    )
    .register("zhipu-chat", zhipu)
    .register(
      "kimi-chat",
      factory((selection) => createKimiModel(selection, options)),
    )
    .register(
      "anthropic-messages",
      factory((selection) => createAnthropicModel(selection, options)),
    )
    .register(
      "openai-responses",
      factory((selection) => createOpenAIModel(selection, options)),
    )
    .register(
      "openai-chat-completions",
      factory((selection) => createOpenAIChatCompletionsModel(selection, options)),
    );
  return registry;
}

/** @experimental */
export function createBuiltinProviderModel(
  selection: ProviderModelSelection,
  options: BuiltinProviderAdapterRegistryOptions = {},
): Model {
  return createBuiltinProviderAdapterRegistry(options).create(selection);
}

function createGeminiModel(
  selection: ProviderModelSelection,
  dependencies: BuiltinProviderAdapterRegistryOptions,
): Model {
  const maxOutputTokens =
    optionalPositiveInteger(modelOption(selection, "maxOutputTokens"), optionField(selection, "maxOutputTokens")) ??
    selection.limits?.maxOutputTokens;
  const reasoningEffort = optionalString(
    tuningOption(selection, "reasoningEffort"),
    optionField(selection, "reasoningEffort"),
  );
  const includeThoughts = optionalBoolean(
    tuningOption(selection, "includeThoughts"),
    optionField(selection, "includeThoughts"),
  );
  const thinkingBudget = tuningOption(selection, "thinkingBudget");
  if (
    thinkingBudget !== undefined &&
    (typeof thinkingBudget !== "number" || !Number.isSafeInteger(thinkingBudget) || thinkingBudget < -1)
  )
    throw new ProviderConfigurationError(
      `${optionField(selection, "thinkingBudget")} must be an integer greater than or equal to -1`,
    );
  const baseURL = providerBaseURL(selection);
  const options: GeminiModelOptions = omitUndefined({
    webSearch: validateWebSearch(selection.adapter, selectionWebSearch(selection)),
    ...credentials(selection),
    baseURL,
    maxOutputTokens,
    reasoningEffort,
    includeThoughts,
    thinkingBudget,
    fetch: dependencies.fetch,
  });
  return attachModelLimits(new GeminiModel(options), selection.limits, maxOutputTokens);
}

function createDeepSeekModel(
  selection: ProviderModelSelection,
  dependencies: BuiltinProviderAdapterRegistryOptions,
): Model {
  const thinking = optionalEnum(
    tuningOption(selection, "thinking"),
    optionField(selection, "thinking"),
    THINKING_TYPES,
  );
  const reasoningEffort = optionalString(
    tuningOption(selection, "reasoningEffort"),
    optionField(selection, "reasoningEffort"),
  );
  const maxTokens =
    optionalPositiveInteger(tuningOption(selection, "maxTokens"), optionField(selection, "maxTokens")) ??
    selection.limits?.maxOutputTokens;
  const baseURL = providerBaseURL(selection);
  const options: DeepSeekModelOptions = omitUndefined({
    webSearch: validateWebSearch(selection.adapter, selectionWebSearch(selection)),
    ...credentials(selection),
    baseURL,
    thinking,
    reasoningEffort,
    maxTokens,
    fetch: dependencies.fetch,
  });
  return attachModelLimits(new DeepSeekModel(options), selection.limits, maxTokens);
}

function createZhipuModel(
  selection: ProviderModelSelection,
  dependencies: BuiltinProviderAdapterRegistryOptions,
): Model {
  const thinking = optionalEnum(
    tuningOption(selection, "thinking"),
    optionField(selection, "thinking"),
    THINKING_TYPES,
  );
  const clearThinking = optionalBoolean(
    tuningOption(selection, "clearThinking"),
    optionField(selection, "clearThinking"),
  );
  const reasoningEffort = optionalString(
    tuningOption(selection, "reasoningEffort"),
    optionField(selection, "reasoningEffort"),
  );
  const maxTokens =
    optionalPositiveInteger(tuningOption(selection, "maxTokens"), optionField(selection, "maxTokens")) ??
    selection.limits?.maxOutputTokens;
  const baseURL = providerBaseURL(selection);
  const options: ZhipuModelOptions = omitUndefined({
    webSearch: validateWebSearch(selection.adapter, selectionWebSearch(selection)),
    ...credentials(selection),
    baseURL,
    thinking,
    clearThinking,
    reasoningEffort,
    maxTokens,
    fetch: dependencies.fetch,
  });
  return attachModelLimits(new ZhipuModel(options), selection.limits, maxTokens);
}

function createKimiModel(
  selection: ProviderModelSelection,
  dependencies: BuiltinProviderAdapterRegistryOptions,
): Model {
  const thinking = optionalKimiThinking(tuningOption(selection, "thinking"), optionField(selection, "thinking"));
  const reasoningEffort = optionalString(
    tuningOption(selection, "reasoningEffort"),
    optionField(selection, "reasoningEffort"),
  );
  const maxTokens =
    optionalPositiveInteger(tuningOption(selection, "maxTokens"), optionField(selection, "maxTokens")) ??
    selection.limits?.maxOutputTokens;
  const baseURL = providerBaseURL(selection);
  const options: KimiModelOptions = omitUndefined({
    webSearch: validateWebSearch(selection.adapter, selectionWebSearch(selection)),
    ...credentials(selection),
    baseURL,
    thinking,
    reasoningEffort,
    maxTokens,
    fetch: dependencies.fetch,
  });
  return attachModelLimits(new KimiModel(options), selection.limits, maxTokens);
}

function createAnthropicModel(
  selection: ProviderModelSelection,
  dependencies: BuiltinProviderAdapterRegistryOptions,
): Model {
  const thinking = optionalAnthropicThinking(tuningOption(selection, "thinking"), optionField(selection, "thinking"));
  const reasoningEffort = optionalString(
    tuningOption(selection, "reasoningEffort"),
    optionField(selection, "reasoningEffort"),
  );
  const maxTokens =
    optionalPositiveInteger(tuningOption(selection, "maxTokens"), optionField(selection, "maxTokens")) ??
    selection.limits?.maxOutputTokens;
  const baseURL = providerBaseURL(selection);
  const apiVersion = optionalString(tuningOption(selection, "apiVersion"), optionField(selection, "apiVersion"));
  const caching = Object.hasOwn(selection.options, "promptCaching")
    ? tuningOption(selection, "promptCaching")
    : selection.providerConfig.options?.promptCaching;
  const cachingRecord =
    caching === undefined || caching === false
      ? undefined
      : requireRecord(caching, optionField(selection, "promptCaching"));
  const promptCaching =
    caching === false
      ? false
      : cachingRecord === undefined
        ? undefined
        : omitUndefined({
            ttl: optionalEnum(
              cachingRecord.ttl,
              `${optionField(selection, "promptCaching")}.ttl`,
              ANTHROPIC_CACHE_TTLS,
            ),
            cacheInstructions: optionalBoolean(
              cachingRecord.cacheInstructions,
              `${optionField(selection, "promptCaching")}.cacheInstructions`,
            ),
          });
  const options: AnthropicModelOptions = omitUndefined({
    webSearch: validateWebSearch(selection.adapter, selectionWebSearch(selection)),
    ...credentials(selection),
    baseURL,
    apiVersion,
    promptCaching,
    thinking,
    reasoningEffort,
    maxTokens,
    fetch: dependencies.fetch,
  });
  return attachModelLimits(new AnthropicModel(options), selection.limits, maxTokens);
}

function createOpenAIModel(
  selection: ProviderModelSelection,
  dependencies: BuiltinProviderAdapterRegistryOptions,
): Model {
  const maxOutputTokens =
    optionalPositiveInteger(modelOption(selection, "maxOutputTokens"), optionField(selection, "maxOutputTokens")) ??
    selection.limits?.maxOutputTokens;
  const reasoningEffort = optionalString(
    tuningOption(selection, "reasoningEffort"),
    optionField(selection, "reasoningEffort"),
  );
  const reasoningSummary = optionalEnum(
    tuningOption(selection, "reasoningSummary"),
    optionField(selection, "reasoningSummary"),
    OPENAI_REASONING_SUMMARIES,
  );
  const serverCompactThreshold = optionalPositiveInteger(
    tuningOption(selection, "serverCompactThreshold"),
    optionField(selection, "serverCompactThreshold"),
  );
  const store = optionalBoolean(tuningOption(selection, "store"), optionField(selection, "store"));
  const baseURL = providerBaseURL(selection);
  const options: OpenAIResponsesModelOptions = omitUndefined({
    webSearch: validateWebSearch(selection.adapter, selectionWebSearch(selection)),
    ...credentials(selection),
    baseURL,
    maxOutputTokens,
    reasoningEffort,
    reasoningSummary,
    serverCompactThreshold,
    store,
    fetch: dependencies.fetch,
  });
  return attachModelLimits(new OpenAIResponsesModel(options), selection.limits, maxOutputTokens);
}

function createOpenAIChatCompletionsModel(
  selection: ProviderModelSelection,
  dependencies: BuiltinProviderAdapterRegistryOptions,
): Model {
  const maxOutputTokens =
    optionalPositiveInteger(modelOption(selection, "maxOutputTokens"), optionField(selection, "maxOutputTokens")) ??
    selection.limits?.maxOutputTokens;
  const reasoningEffort = optionalString(
    tuningOption(selection, "reasoningEffort"),
    optionField(selection, "reasoningEffort"),
  );
  const store = optionalBoolean(tuningOption(selection, "store"), optionField(selection, "store"));
  const baseURL = providerBaseURL(selection);
  const options: OpenAIChatCompletionsModelOptions = omitUndefined({
    webSearch: validateWebSearch(selection.adapter, selectionWebSearch(selection)),
    ...credentials(selection),
    baseURL,
    maxOutputTokens,
    reasoningEffort,
    store,
    fetch: dependencies.fetch,
  });
  return attachModelLimits(new OpenAIChatCompletionsModel(options), selection.limits, maxOutputTokens);
}

function credentials(selection: ProviderModelSelection): {
  apiKey: string;
  model: string;
} {
  return {
    apiKey: requiredString(selection.providerConfig.apiKey, providerField(selection, "apiKey")),
    model: requiredString(selection.model, "model"),
  };
}

function providerBaseURL(selection: ProviderModelSelection): string | undefined {
  const field = providerField(selection, "baseURL");
  const value = optionalString(selection.providerConfig.baseURL, field);
  if (value === undefined) return undefined;
  try {
    return normalizeBaseURL(value, field);
  } catch (error) {
    throw new ProviderConfigurationError(error instanceof Error ? error.message : `${field} is invalid`, {
      cause: error,
    });
  }
}

function optionalKimiThinking(value: unknown, field: string): KimiThinkingConfig | undefined {
  if (value === undefined) return undefined;
  const record = requireRecord(value, field);
  const type = optionalEnum(record.type, `${field}.type`, THINKING_TYPES);
  if (type === undefined) {
    throw new ProviderConfigurationError(`${field}.type is required`);
  }
  const keep = record.keep;
  if (keep === undefined) return { type };
  if (keep !== "all" && keep !== null) {
    throw new ProviderConfigurationError(`${field}.keep must be "all" or null`);
  }
  return { type, keep };
}

function optionalAnthropicThinking(value: unknown, field: string): AnthropicThinkingConfig | undefined {
  if (value === undefined) return undefined;
  const record = requireRecord(value, field);
  const type = optionalEnum(record.type, `${field}.type`, ANTHROPIC_THINKING_TYPES);
  if (type === undefined) {
    throw new ProviderConfigurationError(`${field}.type is required`);
  }
  const display = optionalEnum(record.display, `${field}.display`, THINKING_DISPLAYS);
  if (type === "enabled") {
    const budgetTokens = optionalPositiveInteger(record.budgetTokens, `${field}.budgetTokens`);
    if (budgetTokens === undefined) {
      throw new ProviderConfigurationError(`${field}.budgetTokens is required when thinking is enabled`);
    }
    return omitUndefined({ type, budgetTokens, display });
  }
  return omitUndefined({ type, display: type === "disabled" ? undefined : display });
}

function factory(create: (selection: ProviderModelSelection) => Model): ProviderAdapterFactory {
  return { create };
}

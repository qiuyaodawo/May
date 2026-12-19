import { AnthropicModel, type AnthropicModelOptions, type AnthropicThinkingConfig } from "./anthropic/index.js";
import {
  DeepSeekResponsesModel,
  DeepSeekMessagesModel,
  DeepSeekModel,
  type DeepSeekModelOptions,
} from "./deepseek/index.js";
import { KimiModel, type KimiModelOptions, type KimiThinkingConfig } from "./kimi/index.js";
import { OpenAIResponsesModel, type OpenAIReasoningSummary, type OpenAIResponsesModelOptions } from "./openai/index.js";
import { OpenAIChatCompletionsModel, type OpenAIChatCompletionsModelOptions } from "./openai-compatible/index.js";
import { ZhipuModel, type ZhipuModelOptions } from "./zhipu/index.js";
import { omitUndefined, validateTokenPrices, type Model, type TokenPrices } from "@sortedyuan/may/core";
import { GeminiModel, type GeminiModelOptions } from "./gemini/index.js";

import { ProviderConfigurationError } from "./errors.js";
import { isLoopbackURL, normalizeBaseURL } from "./http.js";
import { lookupModelCatalogEntry } from "./model-catalog.js";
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
import type { BUILTIN_PROVIDER_PRESETS } from "./presets.js";

const OPENAI_REASONING_SUMMARIES = new Set<OpenAIReasoningSummary>(["auto", "concise", "detailed"]);
const THINKING_TYPES = new Set(["enabled", "disabled"] as const);
const ANTHROPIC_THINKING_TYPES = new Set(["enabled", "adaptive", "disabled"] as const);
const THINKING_DISPLAYS = new Set(["summarized", "omitted"] as const);
const ANTHROPIC_CACHE_TTLS = new Set(["5m", "1h"] as const);
const CACHE_POLICIES = new Set(["auto", "off"] as const);

const adapters = {
  "google-gemini": createGeminiModel,
  "deepseek-chat": createDeepSeekModel,
  "deepseek-messages": createDeepSeekModel,
  "deepseek-responses": createDeepSeekResponsesModel,
  "zhipu-chat": createZhipuModel,
  "kimi-chat": createKimiModel,
  "anthropic-messages": createAnthropicModel,
  "openai-responses": createOpenAIModel,
  "openai-chat-completions": createOpenAIChatCompletionsModel,
} satisfies Record<
  (typeof BUILTIN_PROVIDER_PRESETS)[number]["adapter"],
  (selection: ProviderModelSelection, options: BuiltinProviderAdapterRegistryOptions) => Model
>;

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
  for (const [name, create] of Object.entries(adapters)) {
    registry.register(
      name,
      factory((selection) => create(selection, options)),
    );
  }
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
  const model =
    selection.adapter === "deepseek-messages"
      ? new DeepSeekMessagesModel(
          omitUndefined({
            ...options,
            apiVersion: optionalString(modelOption(selection, "apiVersion"), optionField(selection, "apiVersion")),
          }),
        )
      : new DeepSeekModel(options);
  return attachModelLimits(model, selection.limits, maxTokens);
}

function createDeepSeekResponsesModel(
  selection: ProviderModelSelection,
  dependencies: BuiltinProviderAdapterRegistryOptions,
): Model {
  validateWebSearch(selection.adapter, selectionWebSearch(selection));
  const maxOutputTokens =
    optionalPositiveInteger(modelOption(selection, "maxOutputTokens"), optionField(selection, "maxOutputTokens")) ??
    selection.limits?.maxOutputTokens;
  const model = new DeepSeekResponsesModel(
    omitUndefined({
      ...credentials(selection),
      baseURL: providerBaseURL(selection),
      maxOutputTokens,
      reasoningEffort: optionalString(
        modelOption(selection, "reasoningEffort"),
        optionField(selection, "reasoningEffort"),
      ),
      fetch: dependencies.fetch,
    }),
  );
  return attachModelLimits(model, selection.limits, maxOutputTokens);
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
    cachePolicy: optionalEnum(
      tuningOption(selection, "cachePolicy") ?? selection.providerConfig.options?.cachePolicy,
      optionField(selection, "cachePolicy"),
      CACHE_POLICIES,
    ),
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
    ...chatCredentials(selection, baseURL),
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

function chatCredentials(selection: ProviderModelSelection, baseURL: string | undefined) {
  const allowEmptyApiKey = optionalBoolean(
    tuningOption(selection, "allowEmptyApiKey") ?? selection.providerConfig.options?.allowEmptyApiKey,
    optionField(selection, "allowEmptyApiKey"),
  );
  if (allowEmptyApiKey === true || (baseURL !== undefined && isLoopbackURL(baseURL))) {
    return { apiKey: selection.providerConfig.apiKey ?? "", model: selection.model, allowEmptyApiKey };
  }
  return credentials(selection);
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
  return {
    create(selection) {
      const model = create(selection);
      const entry = lookupModelCatalogEntry(selection.adapter, selection.model);
      const prices = configuredTokenPrices(selection) ?? entry?.pricing;
      if (entry === undefined) return attachModelLimits(model, model.limits, undefined, prices);
      return attachModelLimits(
        model,
        {
          contextWindowTokens: model.limits?.contextWindowTokens ?? entry.contextWindowTokens,
          maxOutputTokens: model.limits?.maxOutputTokens ?? entry.defaultOutputTokens ?? entry.maxOutputTokens,
        },
        undefined,
        prices,
      );
    },
  };
}

function configuredTokenPrices(selection: ProviderModelSelection): Readonly<TokenPrices> | undefined {
  const value = tuningOption(selection, "tokenPrices") ?? selection.providerConfig.options?.tokenPrices;
  if (value === undefined) return undefined;
  const field = optionField(selection, "tokenPrices");
  const prices = requireRecord(value, field);
  const { inputUsdPerMillion, outputUsdPerMillion } = prices;
  if (typeof inputUsdPerMillion !== "number" || typeof outputUsdPerMillion !== "number") {
    throw new ProviderConfigurationError(`${field} requires numeric inputUsdPerMillion and outputUsdPerMillion`);
  }
  const checked = { ...prices, inputUsdPerMillion, outputUsdPerMillion };
  validateTokenPrices(checked);
  return Object.freeze(checked);
}

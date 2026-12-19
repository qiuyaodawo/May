import { omitUndefined, type TokenPrices } from "@sortedyuan/may/core";

/** @experimental */
export interface ModelCatalogEntry {
  readonly providerId: string;
  readonly modelId: string;
  readonly contextWindowTokens: number;
  readonly maxOutputTokens: number;
  readonly defaultOutputTokens?: number;
  readonly reasoning: boolean;
  readonly vision: boolean;
  readonly tools: boolean;
  readonly pricing: Readonly<TokenPrices>;
}

/** @experimental */
export const BUILTIN_MODEL_CATALOG: readonly ModelCatalogEntry[] = Object.freeze([
  // https://developers.openai.com/api/docs/models/gpt-5.4-mini
  entry("openai", "gpt-5.4-mini", 400_000, 128_000, true, 0.75, 4.5, 0.075),
  // https://platform.claude.com/docs/en/about-claude/pricing (5-minute cache writes)
  entry("anthropic", "claude-sonnet-5-5", 1_000_000, 128_000, true, 2, 10, 0.1, 2.5),
  // https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite
  entry("google", "gemini-3.5-flash-lite", 1_048_576, 65_536, true, 0.3, 2.5, 0.03),
  // https://api-docs.deepseek.com/quick_start/pricing/ (peak rates)
  entry("deepseek", "deepseek-flash", 1_048_576, 393_216, true, 0.3, 1.2, 0.006),
  entry("deepseek", "deepseek-v4-pro", 1_048_576, 393_216, false, 1.32, 3.96, 0.044),
  // https://www.kimi.com/resources/kimi-k3-pricing (5-minute cache writes)
  entry("kimi", "kimi-k3", 1_048_576, 1_048_576, true, 3, 15, 0.3, 3, 131_072),
  // https://docs.z.ai/guides/overview/pricing (limits rounded in hosted documentation)
  entry("zhipu", "glm-5.1", 200_000, 128_000, false, 1.4, 4.4, 0.26),
]);

const providerAliases = new Map([
  ["openai-responses", "openai"],
  ["openai-chat-completions", "openai"],
  ["anthropic-messages", "anthropic"],
  ["google-gemini", "google"],
  ["gemini", "google"],
  ["deepseek-chat", "deepseek"],
  ["deepseek-responses", "deepseek"],
  ["deepseek-messages", "deepseek"],
  ["kimi-chat", "kimi"],
  ["moonshot", "kimi"],
  ["zhipu-chat", "zhipu"],
  ["z.ai", "zhipu"],
]);

/** @experimental */
export function lookupModelCatalogEntry(providerId: string, modelId: string): ModelCatalogEntry | undefined {
  const provider = providerAliases.get(providerId) ?? providerId;
  const model =
    provider === "deepseek" && ["deepseek-v4-flash", "deepseek-v4-flash-vision-exp"].includes(modelId)
      ? "deepseek-flash"
      : modelId;
  return BUILTIN_MODEL_CATALOG.find((value) => value.providerId === provider && value.modelId === model);
}

/** @experimental */
export function resolveModelPricing(providerId: string, modelId: string): Readonly<TokenPrices> | undefined {
  return lookupModelCatalogEntry(providerId, modelId)?.pricing;
}

function entry(
  providerId: string,
  modelId: string,
  contextWindowTokens: number,
  maxOutputTokens: number,
  vision: boolean,
  inputUsdPerMillion: number,
  outputUsdPerMillion: number,
  cachedReadUsdPerMillion: number,
  cachedWriteUsdPerMillion?: number,
  defaultOutputTokens?: number,
): ModelCatalogEntry {
  return Object.freeze({
    providerId,
    modelId,
    contextWindowTokens,
    maxOutputTokens,
    ...omitUndefined({ defaultOutputTokens }),
    reasoning: true,
    vision,
    tools: true,
    pricing: Object.freeze(
      omitUndefined({ inputUsdPerMillion, outputUsdPerMillion, cachedReadUsdPerMillion, cachedWriteUsdPerMillion }),
    ),
  });
}

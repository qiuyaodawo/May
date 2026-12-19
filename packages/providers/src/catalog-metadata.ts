import type { ModelCapabilityKey } from "@sortedyuan/config";
import { omitUndefined, type TokenPrices } from "@sortedyuan/may/core";
import type { CapabilityValue, ModelCapabilityFields } from "./capability-types.js";
import { known } from "./capability-values.js";
import { isRecord } from "./protocol-guards.js";

function names(value: unknown): string[] | undefined {
  if (
    !Array.isArray(value) ||
    !value.length ||
    !value.every((item): item is string => typeof item === "string" && item.trim().length > 0)
  )
    return undefined;
  return [...new Set(value)];
}

function positive(...values: unknown[]) {
  return values.find((value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0);
}

function perMillion(value: unknown): number | undefined {
  if (typeof value !== "number" && !(typeof value === "string" && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/iu.test(value)))
    return undefined;
  const [coefficient, exponent] = String(value).toLowerCase().split("e");
  const price = Number(coefficient + "e" + (Number(exponent ?? 0) + 6));
  return Number.isFinite(price) && price >= 0 ? price : undefined;
}

function tokenRates(pricing: Record<string, unknown>): TokenPrices | undefined {
  const inputUsdPerMillion = perMillion(pricing.prompt);
  const outputUsdPerMillion = perMillion(pricing.completion);
  if (inputUsdPerMillion === undefined || outputUsdPerMillion === undefined) return undefined;
  return omitUndefined({
    inputUsdPerMillion,
    outputUsdPerMillion,
    cachedReadUsdPerMillion: perMillion(pricing.input_cache_read),
    cachedWriteUsdPerMillion: perMillion(pricing.input_cache_write),
  });
}

export function catalogPrices(entry: Record<string, unknown>): TokenPrices | undefined {
  const pricing = entry.pricing;
  if (
    !isRecord(pricing) ||
    (pricing.currency !== undefined && pricing.currency !== "USD") ||
    (pricing.unit !== undefined && pricing.unit !== "token")
  )
    return undefined;
  const base = tokenRates(pricing);
  if (!base || !Array.isArray(pricing.overrides)) return base;
  const tiers = pricing.overrides
    .flatMap((tier) => {
      if (
        !isRecord(tier) ||
        (tier.currency !== undefined && tier.currency !== "USD") ||
        (tier.unit !== undefined && tier.unit !== "token")
      )
        return [];
      const minInputTokens = positive(tier.min_prompt_tokens);
      const rates = tokenRates({ ...pricing, ...tier });
      return minInputTokens && rates ? [{ minInputTokens, ...rates }] : [];
    })
    .sort((a, b) => a.minInputTokens - b.minInputTokens);
  return tiers.length && tiers.every((tier, i) => i === 0 || tiers[i - 1]?.minInputTokens !== tier.minInputTokens)
    ? { ...base, tiers }
    : base;
}

export function catalogFields(entry: Record<string, unknown>): ModelCapabilityFields {
  const fields: Partial<Record<ModelCapabilityKey, CapabilityValue>> = {};
  const set = (key: ModelCapabilityKey, value: boolean | number | string[] | undefined) => {
    if (value !== undefined) fields[key] = known(value, "provider");
  };
  const top = isRecord(entry.top_provider) ? entry.top_provider : {};
  set(
    "contextWindowTokens",
    positive(entry.context_window, entry.context_length, top.context_length, entry.max_context_window),
  );
  set("maxInputTokens", positive(entry.max_input_tokens, entry.inputTokenLimit, entry.max_input_length));
  set(
    "maxOutputTokens",
    positive(entry.max_output_tokens, top.max_completion_tokens, entry.max_completion_tokens, entry.outputTokenLimit),
  );
  const architecture = isRecord(entry.architecture) ? entry.architecture : {};
  const modalities = isRecord(entry.modalities) ? entry.modalities : {};
  for (const direction of ["input", "output"] as const) {
    const key = direction + "_modalities";
    const list = names(entry[key]) ?? names(modalities[direction]) ?? names(architecture[key]);
    if (!list) continue;
    set(direction === "input" ? "inputModalities" : "outputModalities", list);
    for (const kind of ["text", "image", "audio"] as const) set(`${direction}.${kind}`, list.includes(kind));
    if (direction === "input") {
      const pdf = list.includes("pdf");
      set("input.file", list.includes("file") || pdf);
      if (pdf && !list.includes("file")) set("fileTypes", ["application/pdf"]);
    }
  }
  const parameters = names(entry.supported_parameters);
  set("supportedParameters", parameters);
  if (typeof entry.tool_call === "boolean") set("tools", entry.tool_call);
  else if (parameters?.includes("tools")) set("tools", true);
  if (parameters?.includes("response_format")) set("structuredOutput.json", true);
  if (parameters?.includes("structured_outputs")) set("structuredOutput.jsonSchema", true);
  set("nativeEndpoints", names(entry.native_endpoints));
  const protocols = entry.api_capabilities;
  if (isRecord(protocols))
    set(
      "nativeProtocols",
      names(Object.keys(protocols).filter((key) => isRecord(protocols[key]) || protocols[key] === true)),
    );
  if (Array.isArray(entry.service_tiers))
    set("serviceTiers", names(entry.service_tiers.map((tier) => (isRecord(tier) ? tier.id : tier))));
  if (isRecord(entry.reasoning)) {
    for (const [name, key] of [
      ["mandatory", "reasoning.mandatory"],
      ["default_enabled", "reasoning.defaultEnabled"],
      ["persistent", "reasoning.persistent"],
      ["supports_max_tokens", "reasoning.supportsMaxTokens"],
    ] as const) {
      const flag = entry.reasoning[name];
      if (typeof flag === "boolean") set(key, flag);
    }
  }
  const tools = isRecord(entry.capabilities) ? entry.capabilities.server_tools : undefined;
  if (isRecord(tools) && isRecord(tools.web_search) && typeof tools.web_search.supported === "boolean")
    set("serverTools.webSearch", tools.web_search.supported);
  return fields;
}

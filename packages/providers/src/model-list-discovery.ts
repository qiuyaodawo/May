import { createHash } from "node:crypto";
import { DiscoveryCache, type Snapshot } from "./discovery-cache.js";
import type { ModelCapabilityFields, ReasoningEffortCapabilities } from "./capability-types.js";
import { catalogFields, catalogPrices } from "./catalog-metadata.js";
import type { TokenPrices } from "@sortedyuan/may/core";
import { isRecord } from "./protocol-guards.js";
import { cancelResponseBody, normalizeBaseURL } from "./http.js";
import type { ProviderModelSelection } from "./types.js";

interface ModelEndpoint {
  readonly url: string;
  readonly headers: Record<string, string>;
  /** Selects the entry describing the requested model from the parsed response body. */
  readonly entry: (body: Record<string, unknown>) => unknown;
}
const BEARER_DEFAULT_BASE_URLS: Readonly<Record<string, string>> = {
  "openai-responses": "https://api.openai.com/v1",
  "openai-chat-completions": "https://api.openai.com/v1",
  "deepseek-chat": "https://api.deepseek.com",
  "deepseek-responses": "https://api.deepseek.com",
  "kimi-chat": "https://api.moonshot.ai/v1",
  "zhipu-chat": "https://open.bigmodel.cn/api/paas/v4",
};
/** Finds `models[]` entries by `slug` (CLIProxyAPI's Codex catalog) and `data[]` entries by `id`. */
function listEntry(model: string): (body: Record<string, unknown>) => unknown {
  return (body) =>
    Array.isArray(body.models)
      ? body.models.find((entry) => isRecord(entry) && entry.slug === model)
      : Array.isArray(body.data)
        ? body.data.find((entry) => isRecord(entry) && entry.id === model)
        : undefined;
}
function modelEndpoint(selection: ProviderModelSelection): ModelEndpoint | undefined {
  const { adapter, model, providerConfig, options } = selection;
  const apiKey =
    providerConfig.apiKey === undefined || providerConfig.apiKey.trim() === "" ? undefined : providerConfig.apiKey;
  const bearer = BEARER_DEFAULT_BASE_URLS[adapter];
  if (bearer !== undefined) {
    return {
      url: `${normalizeBaseURL(providerConfig.baseURL ?? bearer)}/models?client_version=may`,
      headers: apiKey === undefined ? {} : { Authorization: `Bearer ${apiKey}` },
      entry: listEntry(model),
    };
  }
  if (adapter === "anthropic-messages" || adapter === "deepseek-messages") {
    const defaultURL =
      adapter === "deepseek-messages" ? "https://api.deepseek.com/anthropic" : "https://api.anthropic.com";
    return {
      url: `${normalizeBaseURL(providerConfig.baseURL ?? defaultURL)}/v1/models?limit=1000`,
      headers: {
        "anthropic-version": typeof options.apiVersion === "string" ? options.apiVersion : "2023-06-01",
        ...(apiKey === undefined ? {} : { "x-api-key": apiKey }),
      },
      entry: listEntry(model),
    };
  }
  if (adapter === "google-gemini") {
    const normalizedModel = model.replace(/^models\//u, "");
    return {
      url: `${normalizeBaseURL(providerConfig.baseURL ?? "https://generativelanguage.googleapis.com/v1beta")}/models/${encodeURIComponent(normalizedModel)}`,
      headers: apiKey === undefined ? {} : { "x-goog-api-key": apiKey },
      entry: (body) =>
        body.name === undefined || body.name === model || body.name === "models/" + normalizedModel ? body : undefined,
    };
  }
  return undefined;
}
function effortNames(levels: readonly unknown[]): string[] {
  return [
    ...new Set(
      levels.flatMap((level) => {
        const effort = typeof level === "string" ? level : isRecord(level) ? level.effort : undefined;
        return typeof effort === "string" && effort.trim() !== "" ? [effort] : [];
      }),
    ),
  ];
}
/** Prefer the first usable level list from the native, DeepSeek or OpenRouter formats. */
function entryReasoningEffort(
  entry: Record<string, unknown>,
  adapter: string,
): ReasoningEffortCapabilities | undefined {
  const effort = isRecord(entry.effort) ? entry.effort : undefined;
  const reasoning = isRecord(entry.reasoning) ? entry.reasoning : undefined;
  if (entry.thinking === false || entry.reasoning === false) return { status: "unsupported", source: "provider" };
  const efforts = [
    entry.supported_reasoning_levels,
    entry.reasoning_levels,
    effort?.supported_levels,
    reasoning?.supported_efforts,
  ]
    .filter(Array.isArray)
    .map(effortNames)
    .find((names) => names.length > 0);
  if (!efforts) return undefined;
  // DeepSeek lists active effort levels only. Responses also uses none to turn thinking off.
  if (adapter === "deepseek-responses" && Array.isArray(effort?.supported_levels) && !efforts.includes("none"))
    efforts.unshift("none");
  const defaultEffort = entry.default_reasoning_level ?? effort?.default_level ?? reasoning?.default_effort;
  return {
    status: "known",
    source: "provider",
    efforts,
    ...(typeof defaultEffort === "string" && efforts.includes(defaultEffort) ? { defaultEffort } : {}),
  };
}
interface Catalog extends Snapshot {
  readonly body: Record<string, unknown> | undefined;
}

function endpointKey(endpoint: ModelEndpoint): string {
  return createHash("sha256")
    .update(JSON.stringify([endpoint.url, endpoint.headers]))
    .digest("hex");
}

function fallbackEndpoint(selection: ProviderModelSelection, primary: ModelEndpoint): ModelEndpoint | undefined {
  const { baseURL, apiKey } = selection.providerConfig;
  // Only probe the configured gateway namespace. Never retry a bearer list already queried.
  if (!baseURL && selection.adapter !== "deepseek-messages") return undefined;
  const base = new URL(normalizeBaseURL(baseURL ?? "https://api.deepseek.com"));
  base.pathname = base.pathname.replace(/\/+$/u, "").replace(/\/v1(?:beta\d*)?$/u, "") + "/v1/models";
  base.search = "?client_version=may";
  const original = new URL(primary.url);
  if (base.origin !== original.origin || (base.pathname === original.pathname && base.search === original.search))
    return undefined;
  return {
    url: base.href,
    headers: apiKey?.trim() ? { Authorization: "Bearer " + apiKey } : {},
    entry: listEntry(selection.model),
  };
}

export class ModelListCapabilityDiscovery {
  readonly name = "model-list";
  private readonly cache: DiscoveryCache<Catalog>;
  constructor(
    private readonly fetchImplementation: typeof globalThis.fetch,
    private readonly ttl: number,
    maxEntries: number,
  ) {
    this.cache = new DiscoveryCache(maxEntries);
  }
  invalidate(selection?: ProviderModelSelection): void {
    if (!selection) {
      this.cache.invalidate();
      return;
    }
    const primary = modelEndpoint(selection);
    if (!primary) return;
    this.cache.invalidate(endpointKey(primary));
    const fallback = fallbackEndpoint(selection, primary);
    if (fallback) this.cache.invalidate(endpointKey(fallback));
  }
  async discoverForResolve(selection: ProviderModelSelection, skipReasoning: boolean, refresh: boolean) {
    let tokenPrices: TokenPrices | undefined;
    let fields: ModelCapabilityFields | undefined;
    let reasoningEffort: ReasoningEffortCapabilities | undefined;
    let observedAt = Date.now();
    let expiresAt = observedAt + this.ttl;
    let failed = false;
    try {
      const primary = modelEndpoint(selection);
      let endpoint = primary;
      let first = true;
      while (endpoint) {
        const catalog = await this.read(endpoint, refresh);
        observedAt = first ? catalog.observedAt : Math.min(observedAt, catalog.observedAt);
        expiresAt = first ? catalog.expiresAt : Math.min(expiresAt, catalog.expiresAt);
        const entry = catalog.body && endpoint.entry(catalog.body);
        if (isRecord(entry)) {
          fields = { ...catalogFields(entry), ...fields };
          tokenPrices ??= catalogPrices(entry);
          reasoningEffort ??= entryReasoningEffort(entry, selection.adapter);
        }
        if (!first || reasoningEffort?.status === "unsupported") break;
        const missingMetadata = !fields?.contextWindowTokens || !fields.maxOutputTokens || !fields["input.text"];
        if ((skipReasoning || reasoningEffort) && !missingMetadata) break;
        endpoint = fallbackEndpoint(selection, endpoint);
        first = false;
      }
    } catch {
      failed = true;
    }
    return {
      observedAt,
      expiresAt,
      failed,
      ...(fields ? { fields } : {}),
      ...(tokenPrices ? { tokenPrices } : {}),
      ...(!skipReasoning && reasoningEffort ? { reasoningEffort } : {}),
    };
  }
  private read(endpoint: ModelEndpoint, refresh: boolean) {
    return this.cache.read(endpointKey(endpoint), refresh, async () => {
      const response = await this.fetchImplementation(endpoint.url, {
        signal: AbortSignal.timeout(10_000),
        headers: endpoint.headers,
        redirect: "error",
      });
      let body: unknown;
      if (!response.ok) {
        await cancelResponseBody(response);
        if (response.status !== 404 && response.status !== 405) throw new Error("Capability catalog request failed");
      } else {
        body = await response.json();
        if (!isRecord(body)) throw new Error("Invalid model catalog");
      }
      const observedAt = Date.now();
      return { body: isRecord(body) ? body : undefined, observedAt, expiresAt: observedAt + this.ttl };
    });
  }
}

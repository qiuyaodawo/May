import type {
  ModelCapabilityDiscovery,
  ModelCapabilityFields,
  ReasoningEffortCapabilities,
} from "./capability-types.js";
import { known } from "./capability-values.js";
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
      entry: (body) => body,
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
/** Reads `supported_reasoning_levels`, `reasoning_levels`, `effort.supported_levels` or Gemini's `thinking: false`. */
function entryReasoningEffort(
  entry: Record<string, unknown>,
  adapter: string,
): ReasoningEffortCapabilities | undefined {
  const effort = isRecord(entry.effort) ? entry.effort : undefined;
  const levels = Array.isArray(entry.supported_reasoning_levels)
    ? entry.supported_reasoning_levels
    : Array.isArray(entry.reasoning_levels)
      ? entry.reasoning_levels
      : Array.isArray(effort?.supported_levels)
        ? effort.supported_levels
        : undefined;
  if (levels === undefined) return entry.thinking === false ? { status: "unsupported", source: "provider" } : undefined;
  const efforts = effortNames(levels);
  if (efforts.length === 0) return undefined;
  // DeepSeek lists active effort levels only. Responses also uses none to turn thinking off.
  if (adapter === "deepseek-responses" && Array.isArray(effort?.supported_levels) && !efforts.includes("none"))
    efforts.unshift("none");
  const defaultEffort = entry.default_reasoning_level ?? effort?.default_level;
  return {
    status: "known",
    source: "provider",
    efforts,
    ...(typeof defaultEffort === "string" && efforts.includes(defaultEffort) ? { defaultEffort } : {}),
  };
}
function entryCapabilities(entry: unknown): ModelCapabilityFields | undefined {
  if (
    !isRecord(entry) ||
    !isRecord(entry.capabilities) ||
    !isRecord(entry.capabilities.server_tools) ||
    !isRecord(entry.capabilities.server_tools.web_search)
  )
    return undefined;
  const supported = entry.capabilities.server_tools.web_search.supported;
  return typeof supported === "boolean" ? { "serverTools.webSearch": known(supported, "provider") } : undefined;
}
/** Reads reasoning levels from the model endpoint of every built-in adapter. */
export class ModelListCapabilityDiscovery implements ModelCapabilityDiscovery {
  readonly name = "model-list";
  constructor(private readonly fetchImplementation: typeof globalThis.fetch) {}
  async discoverForResolve(
    selection: ProviderModelSelection,
    skipReasoning: boolean,
  ): Promise<{ readonly fields?: ModelCapabilityFields; readonly reasoningEffort?: ReasoningEffortCapabilities }> {
    const needsCapabilities = selection.adapter === "anthropic-messages";
    if (!needsCapabilities && skipReasoning) return {};
    const endpoint = modelEndpoint(selection);
    if (endpoint === undefined) return {};
    const entry = await this.fetchEntry(endpoint);
    if (entry === undefined) return {};
    const fields = needsCapabilities ? entryCapabilities(entry) : undefined;
    const reasoningEffort =
      !skipReasoning && isRecord(entry) ? entryReasoningEffort(entry, selection.adapter) : undefined;
    return {
      ...(fields === undefined ? {} : { fields }),
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    };
  }
  async discoverCapabilities(selection: ProviderModelSelection): Promise<ModelCapabilityFields | undefined> {
    if (selection.adapter !== "anthropic-messages") return undefined;
    const endpoint = modelEndpoint(selection);
    if (endpoint === undefined) return undefined;
    const entry = await this.fetchEntry(endpoint);
    return entryCapabilities(entry);
  }
  async discoverReasoningEffort(selection: ProviderModelSelection): Promise<ReasoningEffortCapabilities | undefined> {
    const endpoint = modelEndpoint(selection);
    if (endpoint === undefined) return undefined;
    const entry = await this.fetchEntry(endpoint);
    return isRecord(entry) ? entryReasoningEffort(entry, selection.adapter) : undefined;
  }
  private async fetchEntry(endpoint: ModelEndpoint): Promise<unknown> {
    const response = await this.fetchImplementation(endpoint.url, {
      signal: AbortSignal.timeout(10_000),
      headers: endpoint.headers,
    });
    if (response.status === 404) {
      await cancelResponseBody(response);
      return undefined;
    }
    if (!response.ok) {
      await cancelResponseBody(response);
      throw new Error("Capability catalog request failed");
    }
    const body: unknown = await response.json();
    return isRecord(body) ? endpoint.entry(body) : undefined;
  }
}

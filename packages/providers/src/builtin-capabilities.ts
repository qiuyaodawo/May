import type { ModelCapabilityDeclaration, ModelCapabilityKey } from "@sortedyuan/config";
import { omitUndefined } from "@sortedyuan/may/core";
import type { CapabilityValue, ModelCapabilityFields, ReasoningEffortCapabilities } from "./capability-types.js";
import { known } from "./capability-values.js";
import { lookupModelCatalogEntry } from "./model-catalog.js";
import type { ProviderModelSelection } from "./types.js";

/** @experimental */
export function builtinAdapterCapabilities(adapter: string): ModelCapabilityFields {
  if (adapter === "google-gemini")
    return Object.fromEntries(
      Object.entries({
        "input.text": true,
        "input.image": true,
        "input.audio": true,
        "input.file": true,
        "input.resource": false,
        "input.image.sources": ["url", "base64"],
        "input.audio.sources": ["url", "base64"],
        "input.file.sources": ["url", "base64"],
        "output.text": true,
        "output.image": true,
        "output.audio": true,
        tools: true,
        "serverTools.webSearch": true,
        "structuredOutput.json": true,
        "structuredOutput.jsonSchema": true,
        "structuredOutput.schemaDialects": ["draft-07", "2020-12"],
        contextCompaction: false,
        "reasoning.modes": ["effort", "budget"],
      }).map(([field, value]) => [field, known(value, "adapter")]),
    );
  if (
    ![
      "openai-responses",
      "openai-chat-completions",
      "deepseek-chat",
      "deepseek-responses",
      "deepseek-messages",
      "kimi-chat",
      "zhipu-chat",
      "anthropic-messages",
    ].includes(adapter)
  )
    return {};
  const responses = adapter === "openai-responses";
  const anthropic = adapter === "anthropic-messages";
  const openaiChat = adapter === "openai-chat-completions";
  const dsResponses = adapter === "deepseek-responses";
  const values: Partial<Record<ModelCapabilityKey, ModelCapabilityDeclaration>> = {
    "input.text": true,
    "input.image": true,
    "input.audio": false,
    "input.file": responses || anthropic,
    "input.resource": false,
    "input.image.sources":
      responses || dsResponses || anthropic || adapter === "deepseek-messages"
        ? ["url", "base64", "file"]
        : ["url", "base64"],
    "input.file.sources": responses || anthropic ? ["url", "base64", "file"] : false,
    "output.text": true,
    "output.image": responses,
    "output.audio": false,
    tools: true,
    "serverTools.webSearch": responses || anthropic || openaiChat || adapter === "zhipu-chat",
    "structuredOutput.json": responses || openaiChat || dsResponses || adapter === "deepseek-chat",
    "structuredOutput.jsonSchema": responses || openaiChat || dsResponses,
    "structuredOutput.schemaDialects": responses || openaiChat || dsResponses ? ["draft-07", "2020-12"] : false,
    contextCompaction: responses,
    "reasoning.modes": anthropic
      ? ["effort", "budget", "adaptive"]
      : responses
        ? ["effort", "summary"]
        : openaiChat || dsResponses
          ? ["effort"]
          : ["effort", "thinking"],
  };
  return Object.fromEntries(Object.entries(values).map(([field, value]) => [field, known(value, "adapter")]));
}
interface CatalogReasoningEffort {
  readonly efforts: readonly string[];
  readonly defaultEffort?: string;
}
const BUILTIN_REASONING_EFFORTS = new Map<string, CatalogReasoningEffort>([
  ...["openai-responses", "openai-chat-completions"].flatMap((adapter) =>
    ["gpt-5.6", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"].map(
      (model) =>
        [
          catalogKey(adapter, model),
          { efforts: ["none", "low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" },
        ] as const,
    ),
  ),
  ...["deepseek-chat", "deepseek-responses", "deepseek-messages"].flatMap((adapter) =>
    ["deepseek-flash", "deepseek-v4-pro"].map(
      (model) =>
        [
          catalogKey(adapter, model),
          {
            efforts: adapter === "deepseek-responses" ? ["none", "low", "high", "max"] : ["low", "high", "max"],
            defaultEffort: "high",
          },
        ] as const,
    ),
  ),
]);
export function builtinReasoningEffort(selection: ProviderModelSelection): ReasoningEffortCapabilities | undefined {
  const entry = BUILTIN_REASONING_EFFORTS.get(
    catalogKey(
      selection.adapter,
      lookupModelCatalogEntry(selection.adapter, selection.model)?.modelId ?? selection.model,
    ),
  );
  return entry === undefined
    ? undefined
    : omitUndefined({
        status: "known",
        source: "builtin",
        efforts: [...entry.efforts],
        defaultEffort: entry.defaultEffort,
      });
}

export function builtinModelCapability(
  selection: ProviderModelSelection,
  field: ModelCapabilityKey,
): CapabilityValue | undefined {
  const entry = lookupModelCatalogEntry(selection.adapter, selection.model);
  if (entry === undefined) return undefined;
  if (field === "contextWindowTokens") return known(entry.contextWindowTokens, "builtin");
  if (field === "maxOutputTokens") return known(entry.maxOutputTokens, "builtin");
  if (field === "input.image") return known(entry.vision, "builtin");
  if (field === "tools") return known(entry.tools, "builtin");
  return undefined;
}
function catalogKey(adapter: string, model: string): string {
  return `${adapter}\u0000${model}`;
}

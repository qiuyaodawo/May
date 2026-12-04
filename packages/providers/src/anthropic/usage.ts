import type { Usage } from "@sortedyuan/may/core";
import { AnthropicProtocolError } from "./errors.js";
import { requireRecord } from "./stream-validation.js";

export function optionalTokenCount(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new AnthropicProtocolError("Anthropic usage token count must be a non-negative safe integer");
  return value as number;
}

export function createUsage(
  inputTokens: number | undefined,
  outputTokens: number | undefined,
  cachedReadTokens: number | undefined,
  cachedWriteTokens: number | undefined,
  items: readonly NonNullable<Usage["items"]>[number][],
): Usage | undefined {
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cachedReadTokens === undefined &&
    cachedWriteTokens === undefined &&
    items.length === 0
  )
    return undefined;
  const usage: Usage = {};
  if (inputTokens !== undefined) usage.inputTokens = inputTokens;
  if (outputTokens !== undefined) usage.outputTokens = outputTokens;
  if (cachedReadTokens !== undefined) usage.cachedReadTokens = cachedReadTokens;
  if (cachedWriteTokens !== undefined) usage.cachedWriteTokens = cachedWriteTokens;
  if (items.length > 0) usage.items = items;
  if (cachedReadTokens !== undefined || cachedWriteTokens !== undefined)
    usage.tokenRelations = {
      ...(cachedReadTokens === undefined ? {} : { cachedRead: "total" }),
      ...(cachedWriteTokens === undefined ? {} : { cachedWrite: "total" }),
    };
  if (inputTokens !== undefined && outputTokens !== undefined) {
    usage.totalTokens = inputTokens + outputTokens + (cachedReadTokens ?? 0) + (cachedWriteTokens ?? 0);
  }
  if (inputTokens === undefined || outputTokens === undefined)
    usage.completeness = { status: "partial", reason: "provider-token-components-missing" };
  return usage;
}

export function collectUsageItems(
  usage: Record<string, unknown> | undefined,
  items: Map<string, NonNullable<Usage["items"]>[number]>,
): void {
  if (usage === undefined) return;
  const cache =
    usage.cache_creation === undefined || usage.cache_creation === null
      ? undefined
      : requireRecord(usage.cache_creation, "usage.cache_creation");
  for (const [field, id] of [
    ["ephemeral_5m_input_tokens", "cache-write-5m"],
    ["ephemeral_1h_input_tokens", "cache-write-1h"],
  ] as const) {
    const quantity = optionalTokenCount(cache?.[field]);
    if (quantity !== undefined) items.set(id, { id, quantity, unit: "tokens", includedIn: "cachedWrite" });
  }
  const server =
    usage.server_tool_use === undefined || usage.server_tool_use === null
      ? undefined
      : requireRecord(usage.server_tool_use, "usage.server_tool_use");
  for (const [field, id] of [
    ["web_search_requests", "web-search"],
    ["web_fetch_requests", "web-fetch"],
  ] as const) {
    const quantity = optionalTokenCount(server?.[field]);
    if (quantity !== undefined) items.set(id, { id, quantity, unit: "requests", includedIn: "none" });
  }
}

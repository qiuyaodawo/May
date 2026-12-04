import { defineTool, type Tool, type Usage } from "@sortedyuan/may/core";
import {
  WebSearchToolError,
  type WebSearchBackend,
  type WebSearchResultItem,
} from "@sortedyuan/providers/search-backends";
import { z } from "zod";
import { requirePositiveIntegerOption } from "./input.js";

export {
  createDeepSeekSearchBackend,
  createZhipuSearchBackend,
  WebSearchToolError,
  type WebSearchBackend,
  type WebSearchResultItem,
} from "@sortedyuan/providers/search-backends";

/** @experimental */
export interface WebSearchToolOptions {
  readonly backend: WebSearchBackend;
  readonly maxResults?: number;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly maxSummaryChars?: number;
}

/** @experimental */
export interface WebSearchOutput {
  readonly items: readonly WebSearchResultItem[];
  readonly usage: Usage;
}

const querySchema = z.string().refine((value) => value.trim().length > 0 && [...value].length <= 128, {
  message: "query must contain 1 to 128 Unicode characters and cannot be whitespace",
});

/** @experimental */
export function createWebSearchTool(
  options: WebSearchToolOptions,
): Tool<{ query: string; count?: number | undefined }, WebSearchOutput> {
  const maxResults = requirePositiveIntegerOption(options.maxResults, 10, "maxResults");
  if (maxResults > 50) throw new RangeError("maxResults must not exceed 50");
  const timeoutMs = requirePositiveIntegerOption(options.timeoutMs, 30_000, "timeoutMs");
  const maxResponseBytes = requirePositiveIntegerOption(options.maxResponseBytes, 1_048_576, "maxResponseBytes");
  const maxSummaryChars = requirePositiveIntegerOption(options.maxSummaryChars, 2000, "maxSummaryChars");
  const schema = z.object({ query: querySchema, count: z.number().int().min(1).max(maxResults).optional() }).strict();
  return defineTool({
    name: "web_search",
    description: "Search the web. DeepSeek queries support site:, -site:, after:, before:, and lang: operators.",
    workspaceEffect: "read",
    permissionVersion: options.backend.id,
    schema,
    usage(output) {
      return output.usage;
    },
    async execute(input, context) {
      const parsed = schema.parse(input);
      const controller = new AbortController();
      const signal = AbortSignal.any([context.signal, controller.signal]);
      const timer = setTimeout(() => controller.abort(new WebSearchToolError("timeoutMs exceeded")), timeoutMs);
      try {
        signal.throwIfAborted();
        const result = await options.backend.search(
          { query: parsed.query, count: parsed.count ?? maxResults },
          signal,
          { maxResponseBytes },
        );
        signal.throwIfAborted();
        return {
          items: result.items.slice(0, parsed.count ?? maxResults).map((item) => ({
            ...item,
            summary: [...item.summary].slice(0, maxSummaryChars).join(""),
          })),
          usage: result.usage,
        };
      } finally {
        clearTimeout(timer);
      }
    },
  });
}

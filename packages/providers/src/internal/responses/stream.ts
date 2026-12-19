import type { AssistantMessage, ContentPart, ModelEvent, ServerToolCall, ToolCall, Usage } from "@sortedyuan/may/core";
import { omitUndefined } from "@sortedyuan/may/core";
import { readSseData } from "../../http.js";

import { OpenAIResponsesError, OpenAIResponsesProtocolError } from "./errors.js";
import { OPENAI_RESPONSES_MODEL_STATE_TYPE, type OpenAIResponsesUsage } from "./protocol.js";

export async function* streamOpenAIResponse(response: Response, signal: AbortSignal): AsyncIterable<ModelEvent> {
  let completed: unknown;
  for await (const data of readSseData(
    response,
    signal,
    (message, options) => new OpenAIResponsesProtocolError(message, options),
    "OpenAI Responses",
  )) {
    if (data === "[DONE]") continue;
    const event = parseJson(data, "stream event");
    const type = requireString(event.type, "stream event.type");
    if (type === "response.output_text.delta") {
      const delta = requireString(event.delta, `${type}.delta`);
      if (delta !== "") yield { type: "text.delta", delta };
      continue;
    }
    if (type === "response.refusal.delta") {
      const delta = requireString(event.delta, `${type}.delta`);
      if (delta !== "") yield { type: "text.delta", delta };
      continue;
    }
    if (type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") {
      const delta = requireString(event.delta, `${type}.delta`);
      if (delta !== "") yield { type: "reasoning.delta", delta };
      continue;
    }
    if (type === "response.completed") {
      if (completed !== undefined) {
        throw new OpenAIResponsesProtocolError("OpenAI Responses emitted more than one response.completed event");
      }
      completed = event.response;
      continue;
    }
    if (type === "response.failed" || type === "response.incomplete") {
      throw responseFailure(event.response, type);
    }
    if (type === "error") throw streamError(event);
  }
  if (completed === undefined) {
    throw new OpenAIResponsesProtocolError("OpenAI Responses stream ended without response.completed");
  }
  const parsed = parseCompletedOpenAIResponse(completed);
  for (const call of parsed.message.serverToolCalls ?? []) yield { type: "server_tool.updated", call };
  yield omitUndefined({ type: "response.completed", message: parsed.message, usage: parsed.usage });
}

export function parseCompletedOpenAIResponse(value: unknown): {
  message: AssistantMessage;
  usage?: Usage;
} {
  const response = requireRecord(value, "response.completed.response");
  const output = requireArray(response.output, "response.output");
  const content: ContentPart[] = [];
  const toolCalls: ToolCall[] = [];
  const serverToolCalls: ServerToolCall[] = [];
  let searches = 0;

  for (const raw of output) {
    const item = requireRecord(raw, "response.output item");
    const type = requireString(item.type, "response.output item.type");
    if (type === "web_search_call") {
      const status = item.status === "failed" ? "failed" : item.status === "completed" ? "completed" : "pending";
      const action = optionalRecord(item.action);
      if (action === undefined && status !== "failed") {
        throw new OpenAIResponsesProtocolError("web_search_call.action must be an object");
      }
      const actionType = action === undefined ? undefined : requireString(action.type, "web_search_call.action.type");
      if (actionType === "search") searches += 1;
      const sources = (optionalArray(action?.sources) ?? []).map((raw) => {
        const source = requireRecord(raw, "web_search_call source");
        return {
          url: requireString(source.url, "source.url"),
          ...(typeof source.title === "string" ? { title: source.title } : {}),
        };
      });
      serverToolCalls.push({
        id: requireString(item.id, "web_search_call.id"),
        kind: "web_search",
        name: "web_search",
        ...(action === undefined
          ? {}
          : {
              input:
                actionType === "search"
                  ? { queries: action.queries ?? (typeof action.query === "string" ? [action.query] : []) }
                  : action,
            }),
        status,
        ...(sources.length ? { sources } : {}),
      });
      continue;
    }
    if (type === "image_generation_call" && item.result != null) {
      const format = item.output_format ?? "png";
      if (format !== "png" && format !== "jpeg" && format !== "webp")
        throw new OpenAIResponsesProtocolError("Unsupported generated image format");
      const data = requireString(item.result, "image_generation_call.result");
      if (data === "") throw new OpenAIResponsesProtocolError("Generated image is empty");
      content.push({ type: "image", source: { type: "base64", mediaType: `image/${format}`, data } });
      continue;
    }
    if (type === "reasoning") {
      for (const rawPart of optionalArray(item.content) ?? []) {
        const part = requireRecord(rawPart, "reasoning content");
        if (part.type === "reasoning_text")
          content.push({ type: "reasoning", text: requireString(part.text, "reasoning_text.text") });
      }
      for (const rawSummary of optionalArray(item.summary) ?? []) {
        const summary = requireRecord(rawSummary, "reasoning summary");
        if (summary.type === "summary_text") {
          const text = requireString(summary.text, "reasoning summary.text");
          if (text !== "") content.push({ type: "reasoning", text });
        }
      }
      continue;
    }
    if (type === "message") {
      if (item.role !== "assistant") continue;
      for (const rawPart of requireArray(item.content, "message.content")) {
        const part = requireRecord(rawPart, "message content part");
        if (part.type === "output_text") {
          const text = requireString(part.text, "output_text.text");
          const citations = (optionalArray(part.annotations) ?? []).flatMap((raw) => {
            const annotation = requireRecord(raw, "annotation");
            if (annotation.type !== "url_citation") return [];
            const start = annotation.start_index;
            const end = annotation.end_index;
            if (
              !Number.isSafeInteger(start) ||
              !Number.isSafeInteger(end) ||
              (start as number) < 0 ||
              (end as number) < (start as number) ||
              (end as number) > text.length
            )
              throw new OpenAIResponsesProtocolError("Invalid url_citation range");
            return [
              {
                type: "url" as const,
                url: requireString(annotation.url, "citation.url"),
                ...(typeof annotation.title === "string" ? { title: annotation.title } : {}),
                range: { start: start as number, end: end as number },
              },
            ];
          });
          if (text !== "") content.push({ type: "text", text, ...(citations.length ? { citations } : {}) });
        }
        if (part.type === "refusal") {
          const refusal = requireString(part.refusal, "refusal.refusal");
          if (refusal !== "") content.push({ type: "text", text: refusal });
        }
      }
      continue;
    }
    if (type === "function_call") {
      const id = requireString(item.call_id, "function_call.call_id");
      const name = requireString(item.name, "function_call.name");
      const argumentsJson = requireString(item.arguments, "function_call.arguments");
      toolCalls.push({ id, name, input: parseArguments(argumentsJson, id), rawInput: argumentsJson });
    }
  }

  const message: AssistantMessage = {
    role: "assistant",
    content,
    ...(toolCalls.length === 0 ? {} : { toolCalls }),
    ...(serverToolCalls.length === 0 ? {} : { serverToolCalls }),
    modelState: {
      type: OPENAI_RESPONSES_MODEL_STATE_TYPE,
      data: { items: output },
    },
  };
  let usage = parseUsage(response.usage);
  if (searches > 0)
    usage = {
      ...usage,
      ...(usage === undefined
        ? { completeness: { status: "partial" as const, reason: "provider-token-components-missing" } }
        : {}),
      items: [...(usage?.items ?? []), { id: "web-search", quantity: searches, unit: "requests", includedIn: "none" }],
    };
  return omitUndefined({ message, usage });
}

/** @experimental */
export function openAIResponseContent(message: AssistantMessage): readonly ContentPart[] {
  if (
    message.content.some((part) => part.type === "image") ||
    message.modelState?.type !== OPENAI_RESPONSES_MODEL_STATE_TYPE
  )
    return message.content;
  const state = requireRecord(message.modelState.data, "modelState.data");
  const items = requireArray(state.items, "modelState.data.items");
  if (
    !items.some(
      (item) => typeof item === "object" && item !== null && "type" in item && item.type === "image_generation_call",
    )
  )
    return message.content;
  return parseCompletedOpenAIResponse({ output: items }).message.content;
}

export function parseUsage(value: unknown): Usage | undefined {
  if (value === undefined || value === null) return undefined;
  const usage = requireRecord(value, "response.usage") as OpenAIResponsesUsage;
  const inputTokens = optionalTokenCount(usage.input_tokens, "input_tokens");
  const outputTokens = optionalTokenCount(usage.output_tokens, "output_tokens");
  const totalTokens = optionalTokenCount(usage.total_tokens, "total_tokens");
  const inputDetails = optionalRecord(usage.input_tokens_details);
  const outputDetails = optionalRecord(usage.output_tokens_details);
  const cachedReadTokens = optionalTokenCount(inputDetails?.cached_tokens, "input_tokens_details.cached_tokens");
  const reasoningTokens = optionalTokenCount(outputDetails?.reasoning_tokens, "output_tokens_details.reasoning_tokens");
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    cachedReadTokens === undefined &&
    reasoningTokens === undefined
  ) {
    return undefined;
  }
  return omitUndefined({
    inputTokens,
    outputTokens,
    totalTokens,
    cachedReadTokens,
    reasoningTokens,
    ...(cachedReadTokens === undefined && reasoningTokens === undefined
      ? {}
      : {
          tokenRelations: {
            ...(cachedReadTokens === undefined ? {} : { cachedRead: "input" as const }),
            ...(reasoningTokens === undefined ? {} : { reasoning: "output" as const }),
          },
        }),
    ...(inputTokens === undefined || outputTokens === undefined
      ? { completeness: { status: "partial" as const, reason: "provider-token-components-missing" } }
      : {}),
  });
}

function parseArguments(value: string, callId: string): unknown {
  try {
    return JSON.parse(value === "" ? "{}" : value);
  } catch (error) {
    throw new OpenAIResponsesProtocolError(`OpenAI Responses function call "${callId}" has invalid arguments JSON`, {
      cause: error,
    });
  }
}

function responseFailure(value: unknown, type: string): Error {
  const response = requireRecord(value, type);
  const error = optionalRecord(response.error);
  const details = optionalRecord(response.incomplete_details);
  const message =
    typeof error?.message === "string"
      ? error.message
      : typeof details?.reason === "string"
        ? details.reason
        : `OpenAI Responses emitted ${type}`;
  return new OpenAIResponsesError(message, {
    ...(typeof error?.code === "string" ? { providerType: error.code } : {}),
  });
}

function streamError(event: Record<string, unknown>): Error {
  const error = optionalRecord(event.error) ?? event;
  return new OpenAIResponsesError(typeof error.message === "string" ? error.message : "OpenAI Responses stream error", {
    ...(typeof error.code === "string"
      ? { providerType: error.code }
      : typeof error.type === "string"
        ? { providerType: error.type }
        : {}),
    ...(typeof event.request_id === "string" ? { requestId: event.request_id } : {}),
  });
}

function parseJson(value: string, field: string): Record<string, unknown> {
  try {
    return requireRecord(JSON.parse(value), field);
  } catch (error) {
    if (error instanceof OpenAIResponsesProtocolError) throw error;
    throw new OpenAIResponsesProtocolError(`OpenAI Responses emitted invalid JSON for ${field}`, { cause: error });
  }
}

function optionalTokenCount(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new OpenAIResponsesProtocolError(`response.usage.${field} is invalid`);
  }
  return value as number;
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new OpenAIResponsesProtocolError(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  return value === undefined || value === null ? undefined : requireRecord(value, "value");
}

function requireArray(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new OpenAIResponsesProtocolError(`${field} must be an array`);
  }
  return value;
}

function optionalArray(value: unknown): unknown[] | undefined {
  return value === undefined || value === null ? undefined : requireArray(value, "value");
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new OpenAIResponsesProtocolError(`${field} must be a string`);
  }
  return value;
}

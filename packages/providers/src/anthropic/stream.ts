import type { AssistantMessage, Message, ModelEvent, ServerToolCall, ToolCall, Usage } from "@sortedyuan/may/core";
import { readSseData } from "../http.js";
import { AnthropicFinishReasonError, AnthropicProtocolError, AnthropicStreamError } from "./errors.js";
import {
  ANTHROPIC_MODEL_STATE_TYPE,
  type AnthropicAssistantContentBlock,
  type AnthropicRedactedThinkingBlock,
  type AnthropicTextBlock,
  type AnthropicThinkingBlock,
  type AnthropicToolUseBlock,
  type AnthropicServerToolBlock,
} from "./protocol.js";

interface PendingBase {
  stopped: boolean;
}

interface PendingText extends PendingBase {
  kind: "text";
  block: AnthropicTextBlock;
}

interface PendingThinking extends PendingBase {
  kind: "thinking";
  block: AnthropicThinkingBlock;
}

interface PendingRedactedThinking extends PendingBase {
  kind: "redacted_thinking";
  block: AnthropicRedactedThinkingBlock;
}

interface PendingToolUse extends PendingBase {
  kind: "tool_use";
  block: AnthropicToolUseBlock;
  partialJson: string;
}

interface PendingServer extends PendingBase {
  kind: "server";
  block: AnthropicServerToolBlock;
  partialJson: string;
}
type PendingBlock = PendingText | PendingThinking | PendingRedactedThinking | PendingToolUse | PendingServer;

export async function* streamAnthropicResponse(
  response: Response,
  signal: AbortSignal,
  history: readonly Message[] = [],
): AsyncIterable<ModelEvent> {
  const blocks = new Map<number, PendingBlock>();
  let messageId: string | undefined;
  let sawMessageStart = false;
  let sawMessageStop = false;
  let stopReason: string | undefined;
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let cachedReadTokens: number | undefined;
  let cachedWriteTokens: number | undefined;
  const usageItems = new Map<string, NonNullable<Usage["items"]>[number]>();
  const serverCalls = new Map<string, ServerToolCall>();
  for (const message of history)
    if (message.role === "assistant") for (const call of message.serverToolCalls ?? []) serverCalls.set(call.id, call);
  const updatedCalls = new Map<string, ServerToolCall>();
  let container: unknown;

  for await (const data of readSseData(
    response,
    signal,
    (message, options) => new AnthropicProtocolError(message, options),
    "Anthropic",
  )) {
    const event = parseEvent(data);

    if (event.type === "ping") continue;
    if (event.type === "error") throw createStreamError(event);

    if (event.type === "message_start") {
      if (sawMessageStart) {
        throw new AnthropicProtocolError("Anthropic emitted more than one message_start event");
      }
      const message = requireRecord(event.message, "message_start.message");
      messageId = requireString(message.id, "message_start.message.id");
      container = message.container;
      const usage = optionalRecord(message.usage);
      inputTokens = optionalTokenCount(usage?.input_tokens);
      outputTokens = optionalTokenCount(usage?.output_tokens);
      cachedReadTokens = optionalTokenCount(usage?.cache_read_input_tokens);
      cachedWriteTokens = optionalTokenCount(usage?.cache_creation_input_tokens);
      collectUsageItems(usage, usageItems);
      sawMessageStart = true;
      continue;
    }

    if (event.type === "content_block_start") {
      requireActiveMessage(sawMessageStart, sawMessageStop);
      const index = requireIndex(event.index);
      if (blocks.has(index)) {
        throw new AnthropicProtocolError(`Anthropic started content block ${index} more than once`);
      }
      const pending = createPendingBlock(event.content_block, index);
      blocks.set(index, pending);
      if (pending.kind === "text" && pending.block.text !== "") {
        yield { type: "text.delta", delta: pending.block.text };
      }
      if (pending.kind === "thinking" && pending.block.thinking !== "") {
        yield { type: "reasoning.delta", delta: pending.block.thinking };
      }
      if (pending.kind === "server" && pending.block.type.endsWith("_tool_result")) {
        const call = serverResult(pending.block, serverCalls);
        serverCalls.set(call.id, call);
        updatedCalls.set(call.id, call);
        yield { type: "server_tool.updated", call };
      }
      continue;
    }

    if (event.type === "content_block_delta") {
      requireActiveMessage(sawMessageStart, sawMessageStop);
      const index = requireIndex(event.index);
      const block = requirePendingBlock(blocks, index);
      const delta = requireRecord(event.delta, `content block ${index} delta`);
      const deltaType = requireString(delta.type, `content block ${index} delta.type`);
      if (deltaType === "citations_delta") {
        if (block.kind !== "text") throw mismatchedDelta(index, deltaType);
        (block.block.citations ??= []).push(requireRecord(delta.citation, "citation"));
        continue;
      }

      if (deltaType === "text_delta") {
        if (block.kind !== "text") throw mismatchedDelta(index, deltaType);
        const text = requireString(delta.text, `content block ${index} text`);
        block.block.text += text;
        if (text !== "") yield { type: "text.delta", delta: text };
        continue;
      }

      if (deltaType === "thinking_delta") {
        if (block.kind !== "thinking") throw mismatchedDelta(index, deltaType);
        const thinking = requireString(delta.thinking, `content block ${index} thinking`);
        block.block.thinking += thinking;
        if (thinking !== "") {
          yield { type: "reasoning.delta", delta: thinking };
        }
        continue;
      }

      if (deltaType === "signature_delta") {
        if (block.kind !== "thinking") throw mismatchedDelta(index, deltaType);
        block.block.signature += requireString(delta.signature, `content block ${index} signature`);
        continue;
      }

      if (deltaType === "input_json_delta") {
        if (block.kind !== "tool_use" && !(block.kind === "server" && block.block.type === "server_tool_use"))
          throw mismatchedDelta(index, deltaType);
        block.partialJson += requireString(delta.partial_json, `content block ${index} partial_json`);
      }
      // Anthropic may add new delta types; unknown ones are ignored.
      continue;
    }

    if (event.type === "content_block_stop") {
      requireActiveMessage(sawMessageStart, sawMessageStop);
      const index = requireIndex(event.index);
      const block = requirePendingBlock(blocks, index);
      if ((block.kind === "tool_use" || block.kind === "server") && block.partialJson.trim() !== "") {
        block.block.input = parseToolInput(block.partialJson, index);
      }
      if (block.kind === "server" && block.block.type === "server_tool_use") {
        const call: ServerToolCall = {
          id: requireString(block.block.id, "server tool id"),
          kind: requireString(block.block.name, "server tool name").includes("code_execution")
            ? "code_execution"
            : requireString(block.block.name, "server tool name"),
          name: requireString(block.block.name, "server tool name"),
          input: block.block.input,
          status: "pending",
        };
        serverCalls.set(call.id, call);
        updatedCalls.set(call.id, call);
        yield { type: "server_tool.updated", call };
      }
      block.stopped = true;
      continue;
    }

    if (event.type === "message_delta") {
      requireActiveMessage(sawMessageStart, sawMessageStop);
      const delta = requireRecord(event.delta, "message_delta.delta");
      if (event.container !== undefined) container = event.container;
      if (delta.container !== undefined) container = delta.container;
      if (delta.stop_reason !== undefined && delta.stop_reason !== null) {
        stopReason = requireString(delta.stop_reason, "message_delta.delta.stop_reason");
      }
      const usage = optionalRecord(event.usage);
      inputTokens = optionalTokenCount(usage?.input_tokens) ?? inputTokens;
      outputTokens = optionalTokenCount(usage?.output_tokens) ?? outputTokens;
      cachedReadTokens = optionalTokenCount(usage?.cache_read_input_tokens) ?? cachedReadTokens;
      cachedWriteTokens = optionalTokenCount(usage?.cache_creation_input_tokens) ?? cachedWriteTokens;
      collectUsageItems(usage, usageItems);
      continue;
    }

    if (event.type === "message_stop") {
      requireActiveMessage(sawMessageStart, sawMessageStop);
      sawMessageStop = true;
    }
    // Unknown event types are ignored for forward compatibility.
  }

  if (!sawMessageStart || messageId === undefined) {
    throw new AnthropicProtocolError("Anthropic stream ended without a message_start event");
  }
  if (!sawMessageStop) {
    throw new AnthropicProtocolError("Anthropic stream ended without a message_stop event");
  }
  if (stopReason === undefined) {
    throw new AnthropicProtocolError("Anthropic stream ended without a stop_reason");
  }
  if (stopReason !== "end_turn" && stopReason !== "tool_use" && stopReason !== "pause_turn") {
    throw new AnthropicFinishReasonError(stopReason);
  }

  const content = [...blocks.entries()]
    .sort(([left], [right]) => left - right)
    .map(([index, block]) => {
      if (!block.stopped) {
        throw new AnthropicProtocolError(`Anthropic content block ${index} did not stop`);
      }
      return block.block;
    });
  const message = toAssistantMessage(messageId, content);
  for (const block of blocks.values())
    if (block.kind === "tool_use") {
      const call = message.toolCalls?.find((call) => call.id === block.block.id);
      if (call && block.partialJson !== "") call.rawInput = block.partialJson;
    }
  for (const call of serverCalls.values())
    if (call.status === "pending" && !updatedCalls.has(call.id)) updatedCalls.set(call.id, call);
  if (updatedCalls.size > 0) message.serverToolCalls = [...updatedCalls.values()];
  if (stopReason === "pause_turn") message.continuation = "server-tool-pause";
  if (container !== undefined) (message.modelState!.data as Record<string, unknown>).container = container;
  const calls = message.toolCalls ?? [];
  if (stopReason === "tool_use" && calls.length === 0) {
    throw new AnthropicProtocolError("Anthropic stopped for tool_use but emitted no tool calls");
  }
  if (stopReason !== "tool_use" && calls.length > 0) {
    throw new AnthropicProtocolError(`Anthropic emitted tool calls with stop reason "${stopReason}"`);
  }

  const completed: Extract<ModelEvent, { type: "response.completed" }> = {
    type: "response.completed",
    message,
  };
  const usage = createUsage(inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, [...usageItems.values()]);
  if (usage !== undefined) completed.usage = usage;
  yield completed;
}

function parseEvent(data: string): Record<string, unknown> {
  try {
    const event: unknown = JSON.parse(data);
    const record = requireRecord(event, "stream event");
    requireString(record.type, "stream event.type");
    return record;
  } catch (error) {
    if (error instanceof AnthropicProtocolError) throw error;
    throw new AnthropicProtocolError("Anthropic emitted invalid SSE JSON", { cause: error });
  }
}

function createPendingBlock(value: unknown, index: number): PendingBlock {
  const block = requireRecord(value, `content block ${index}`);
  const type = requireString(block.type, `content block ${index}.type`);

  if (type === "text") {
    return {
      kind: "text",
      stopped: false,
      block: {
        type,
        text: requireString(block.text, `content block ${index}.text`),
        ...(block.citations === undefined ? {} : { citations: requireCitations(block.citations) }),
      },
    };
  }
  if (type === "thinking") {
    return {
      kind: "thinking",
      stopped: false,
      block: {
        type,
        thinking: requireString(block.thinking, `content block ${index}.thinking`),
        signature:
          block.signature === undefined || block.signature === null
            ? ""
            : requireString(block.signature, `content block ${index}.signature`),
      },
    };
  }
  if (type === "redacted_thinking") {
    return {
      kind: "redacted_thinking",
      stopped: false,
      block: {
        type,
        data: requireString(block.data, `content block ${index}.data`),
      },
    };
  }
  if (type === "tool_use") {
    return {
      kind: "tool_use",
      stopped: false,
      partialJson: "",
      block: {
        type,
        id: requireString(block.id, `content block ${index}.id`),
        name: requireString(block.name, `content block ${index}.name`),
        input: requireObject(block.input, `content block ${index}.input`),
      },
    };
  }

  if (type === "server_tool_use" || type.endsWith("_tool_result"))
    return {
      kind: "server",
      stopped: false,
      partialJson: "",
      block: structuredClone(block) as AnthropicServerToolBlock,
    };
  throw new AnthropicProtocolError(`Anthropic emitted unsupported content block type "${type}"`);
}

function toAssistantMessage(messageId: string, blocks: AnthropicAssistantContentBlock[]): AssistantMessage {
  const message: AssistantMessage = {
    role: "assistant",
    content: [],
    modelState: {
      type: ANTHROPIC_MODEL_STATE_TYPE,
      data: { messageId, content: blocks },
    },
  };
  const calls: ToolCall[] = [];

  for (const block of blocks) {
    if (block.type === "thinking") {
      message.content.push({ type: "reasoning", text: block.thinking });
    } else if (block.type === "text") {
      if (block.text !== "") {
        const citations = (block.citations ?? [])
          .filter((citation) => citation.type === "web_search_result_location")
          .map((citation) => ({
            type: "url" as const,
            url: requireString(citation.url, "citation.url"),
            ...(typeof citation.title === "string" ? { title: citation.title } : {}),
            ...(typeof citation.cited_text === "string" ? { citedText: citation.cited_text } : {}),
          }));
        message.content.push({ type: "text", text: block.text, ...(citations.length ? { citations } : {}) });
      }
    } else if (block.type === "tool_use") {
      calls.push({ id: block.id, name: block.name, input: block.input });
    }
  }

  if (calls.length > 0) message.toolCalls = calls;
  return message;
}

function requireCitations(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new AnthropicProtocolError("citations must be an array");
  return value.map((item) => requireRecord(item, "citation"));
}

function serverResult(block: AnthropicServerToolBlock, calls: Map<string, ServerToolCall>): ServerToolCall {
  const id = requireString(block.tool_use_id, "server result.tool_use_id");
  const previous = calls.get(id);
  if (previous === undefined) throw new AnthropicProtocolError(`Unmatched server tool result ${id}`);
  const content = block.content;
  if (Array.isArray(content)) {
    const sources = content
      .map((item) => requireRecord(item, "server result"))
      .filter((item) => item.type === "web_search_result")
      .map((item) => ({
        url: requireString(item.url, "search result.url"),
        ...(typeof item.title === "string" ? { title: item.title } : {}),
        ...(typeof item.page_age === "string" ? { published: item.page_age } : {}),
      }));
    return { ...previous, status: "completed", ...(sources.length ? { sources } : {}) };
  }
  const error = optionalRecord(content);
  if (error && typeof error.error_code === "string")
    return { ...previous, status: "failed", error: { code: error.error_code } };
  return { ...previous, status: "completed" };
}

function createStreamError(event: Record<string, unknown>): AnthropicStreamError {
  const error = optionalRecord(event.error);
  const providerType = optionalString(error?.type);
  const requestId = optionalString(event.request_id);
  const message = optionalString(error?.message) ?? "Anthropic stream failed";
  const options: ConstructorParameters<typeof AnthropicStreamError>[0] = {
    message,
  };
  if (providerType !== undefined) options.providerType = providerType;
  if (requestId !== undefined) options.requestId = requestId;
  return new AnthropicStreamError(options);
}

function parseToolInput(input: string, index: number): Record<string, unknown> {
  try {
    return requireObject(JSON.parse(input), `content block ${index} tool input`);
  } catch (error) {
    if (error instanceof AnthropicProtocolError) throw error;
    throw new AnthropicProtocolError(`Anthropic emitted invalid tool input JSON at content block ${index}`, {
      cause: error,
    });
  }
}

function requireActiveMessage(started: boolean, stopped: boolean): void {
  if (!started) {
    throw new AnthropicProtocolError("Anthropic emitted content before message_start");
  }
  if (stopped) {
    throw new AnthropicProtocolError("Anthropic emitted content after message_stop");
  }
}

function requirePendingBlock(blocks: Map<number, PendingBlock>, index: number): PendingBlock {
  const block = blocks.get(index);
  if (!block) {
    throw new AnthropicProtocolError(`Anthropic referenced unknown content block ${index}`);
  }
  if (block.stopped) {
    throw new AnthropicProtocolError(`Anthropic emitted a delta after content block ${index} stopped`);
  }
  return block;
}

function mismatchedDelta(index: number, deltaType: string): AnthropicProtocolError {
  return new AnthropicProtocolError(`Anthropic emitted ${deltaType} for incompatible content block ${index}`);
}

function requireRecord(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AnthropicProtocolError(`Anthropic ${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requireObject(value: unknown, name: string): Record<string, unknown> {
  return requireRecord(value, name);
}

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string") {
    throw new AnthropicProtocolError(`Anthropic ${name} must be a string`);
  }
  return value;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function requireIndex(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new AnthropicProtocolError("Anthropic content block index must be a non-negative safe integer");
  }
  return value as number;
}

function optionalTokenCount(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new AnthropicProtocolError("Anthropic usage token count must be a non-negative safe integer");
  return value as number;
}

function createUsage(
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

function collectUsageItems(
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

import type { Message, ModelEvent, ServerToolCall, Usage } from "@sortedyuan/may/core";
import { readSseData } from "../../http.js";
import { AnthropicFinishReasonError, AnthropicProtocolError, AnthropicStreamError } from "./errors.js";
import { createPendingBlock, serverResult, toAssistantMessage, type PendingBlock } from "./stream-blocks.js";
import { optionalRecord, requireRecord, requireString } from "./stream-validation.js";
import { collectUsageItems, createUsage, optionalTokenCount } from "./usage.js";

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
  const message = toAssistantMessage(messageId, content, container);
  for (const block of blocks.values())
    if (block.kind === "tool_use") {
      const call = message.toolCalls?.find((call) => call.id === block.block.id);
      if (call && block.partialJson !== "") call.rawInput = block.partialJson;
    }
  for (const call of serverCalls.values())
    if (call.status === "pending" && !updatedCalls.has(call.id)) updatedCalls.set(call.id, call);
  if (updatedCalls.size > 0) message.serverToolCalls = [...updatedCalls.values()];
  if (stopReason === "pause_turn") message.continuation = "server-tool-pause";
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
    return requireRecord(JSON.parse(input), `content block ${index} tool input`);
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

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function requireIndex(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new AnthropicProtocolError("Anthropic content block index must be a non-negative safe integer");
  }
  return value as number;
}

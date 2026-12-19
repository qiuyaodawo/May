import type { AssistantMessage, ServerToolCall, ToolCall } from "@sortedyuan/may/core";
import { AnthropicProtocolError } from "./errors.js";
import {
  ANTHROPIC_MODEL_STATE_TYPE,
  type AnthropicAssistantContentBlock,
  type AnthropicRedactedThinkingBlock,
  type AnthropicServerToolBlock,
  type AnthropicTextBlock,
  type AnthropicThinkingBlock,
  type AnthropicToolUseBlock,
} from "./protocol.js";
import { optionalRecord, requireRecord, requireString } from "./stream-validation.js";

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

export type PendingBlock = PendingText | PendingThinking | PendingRedactedThinking | PendingToolUse | PendingServer;

export function createPendingBlock(value: unknown, index: number): PendingBlock {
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
        input: requireRecord(block.input, `content block ${index}.input`),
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

export function toAssistantMessage(
  messageId: string,
  blocks: AnthropicAssistantContentBlock[],
  container: unknown,
): AssistantMessage {
  const message: AssistantMessage = {
    role: "assistant",
    content: [],
    modelState: {
      type: ANTHROPIC_MODEL_STATE_TYPE,
      data: { messageId, content: blocks, ...(container === undefined ? {} : { container }) },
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

export function serverResult(block: AnthropicServerToolBlock, calls: Map<string, ServerToolCall>): ServerToolCall {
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

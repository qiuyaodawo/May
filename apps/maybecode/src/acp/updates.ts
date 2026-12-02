import type { ContentPart, MayEvent } from "@sortedyuan/may/core";
import type { SessionEvent } from "@sortedyuan/may/session";
import type { RpcPeer } from "./protocol.js";

export function sendUpdate(peer: RpcPeer, sessionId: string, update: Record<string, unknown>): void {
  peer.notify("session/update", { sessionId, update });
}

export function runUpdate(
  event: MayEvent | Extract<SessionEvent, { type: "tool.started" | "tool.completed" | "tool.failed" }>,
): Record<string, unknown> | undefined {
  if (event.type === "model.text.delta") return chunk("agent_message_chunk", event.delta);
  if (event.type === "model.reasoning.delta") return chunk("agent_thought_chunk", event.delta);
  if (event.type === "tool.started") {
    return {
      sessionUpdate: "tool_call",
      toolCallId: event.call.id,
      title: event.call.name,
      status: "in_progress",
      rawInput: event.input ?? event.call.input,
    };
  }
  if (event.type === "tool.completed" || event.type === "tool.failed") {
    return {
      sessionUpdate: "tool_call_update",
      toolCallId: event.call.id,
      status: event.type === "tool.completed" ? "completed" : "failed",
      rawOutput: event.type === "tool.completed" ? event.output : event.error,
    };
  }
  return undefined;
}

export function replayUpdates(peer: RpcPeer, sessionId: string, history: readonly SessionEvent[]): void {
  for (const event of history) {
    if (event.type === "input.submitted" || event.type === "assistant.completed") {
      for (const part of event.message.content) {
        const update = partUpdate(part, event.type === "input.submitted");
        if (update) sendUpdate(peer, sessionId, update);
      }
    }
    if (event.type === "tool.started" || event.type === "tool.completed" || event.type === "tool.failed") {
      const update = runUpdate(event);
      if (update) sendUpdate(peer, sessionId, update);
    }
  }
}

function partUpdate(part: ContentPart, isUser: boolean): Record<string, unknown> | undefined {
  if (part.type === "text") return chunk(isUser ? "user_message_chunk" : "agent_message_chunk", part.text);
  if (!isUser && part.type === "reasoning") return chunk("agent_thought_chunk", part.text);
  return undefined;
}

export function chunk(sessionUpdate: string, text: string): Record<string, unknown> {
  return { sessionUpdate, content: { type: "text", text } };
}

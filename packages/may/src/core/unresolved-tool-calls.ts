import type { Message } from "./types.js";

/** @experimental */
export function trackUnresolvedClientToolCalls(
  messages: readonly Message[],
  pending: Set<string> = new Set<string>(),
): Set<string> {
  for (const message of messages) {
    if (message.role === "assistant" && message.toolCalls !== undefined) {
      for (const call of message.toolCalls) pending.add(call.id);
    } else if (message.role === "tool" && message.toolCallId !== undefined) {
      pending.delete(message.toolCallId);
    }
  }
  return pending;
}

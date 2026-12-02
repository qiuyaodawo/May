interface ToolCallMessageLike {
  readonly role: string;
  readonly toolCalls?: readonly { readonly id: string }[];
  readonly toolCallId?: string;
}

export function trackUnresolvedClientToolCalls(
  messages: readonly ToolCallMessageLike[],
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

export function hasUnresolvedClientToolCalls(messages: readonly ToolCallMessageLike[]): boolean {
  return trackUnresolvedClientToolCalls(messages).size > 0;
}

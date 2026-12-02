import type { ContentPart, ContextSnapshot, Message } from "../core/index.js";
import { pendingServerToolInteractionIndex } from "../core/index.js";
import { utf8Bytes } from "../internal/utf8-bytes.js";
import { isInstructionDelta } from "./incremental-instructions.js";

const marker = "[Earlier tool output omitted for context recovery.]";

/** @experimental */
export interface EmergencyOverflowShrinkOptions {
  readonly targetRatio?: number;
  readonly originalMessageBytes?: number;
}

/** @experimental */
export function shrinkMessagesForOverflow(
  messages: readonly Message[],
  { targetRatio = 0.85, originalMessageBytes }: EmergencyOverflowShrinkOptions = {},
): readonly Message[] {
  if (!Number.isFinite(targetRatio) || targetRatio <= 0 || targetRatio >= 1) {
    throw new RangeError("targetRatio must be between zero and one");
  }
  if (originalMessageBytes !== undefined && (!Number.isSafeInteger(originalMessageBytes) || originalMessageBytes < 0)) {
    throw new RangeError("originalMessageBytes must be a non-negative safe integer");
  }
  const protectedIndex = pendingServerToolInteractionIndex(messages) ?? messages.length;
  const turns: Message[][] = [];
  const preserved = messages.slice(protectedIndex);
  let current: Message[] = [];
  for (const message of messages.slice(0, protectedIndex)) {
    if (message.role === "user" && !isInstructionDelta(message) && current.length > 0) {
      turns.push(current);
      current = [];
    }
    current.push(message);
  }
  if (current.length > 0) turns.push(current);
  const latestUserIsProtected = preserved.some((message) => message.role === "user" && !isInstructionDelta(message));
  const oldCount = Math.max(0, turns.length - (latestUserIsProtected ? 0 : 1));
  let size = messageBytes(messages);
  const target = (originalMessageBytes ?? size) * targetRatio;
  const stages: readonly ((turn: Message[]) => Message[])[] = [
    (turn) => turn.map((message) => shortenTool(message, false)),
    (turn) => turn.map((message) => shortenTool(message, true)),
    (turn) =>
      turn.flatMap((message) => {
        if (message.role === "system" || isInstructionDelta(message)) return [message];
        if (message.role !== "user") return [];
        return [{ ...message, content: [{ type: "text", text: excerpt(renderParts(message.content), 512) }] }];
      }),
    (turn) => turn.filter((message) => message.role === "system" || isInstructionDelta(message)),
  ];
  for (const [stage, reduce] of stages.entries()) {
    const count = stage < 2 ? turns.length : oldCount;
    for (let index = 0; index < count && size > target; index++) {
      const previous = turns[index];
      if (previous === undefined) break;
      const next = reduce(previous);
      const saved = messageBytes(previous) - messageBytes(next);
      if (saved > 0) {
        turns[index] = next;
        size -= saved;
      }
    }
  }
  return [...turns.flat(), ...preserved];
}

/** @experimental */
export class EmergencyOverflowShrinkStrategy {
  readonly name = "emergency-overflow-shrink";

  constructor(private readonly options: EmergencyOverflowShrinkOptions = {}) {}

  compact(snapshot: Readonly<ContextSnapshot>): readonly Message[] {
    return shrinkMessagesForOverflow(snapshot.messages, this.options);
  }
}

function shortenTool(message: Message, omit: boolean): Message {
  if (message.role !== "tool") return message;
  const text = renderParts(message.content);
  if (text === marker || (!omit && text.length <= 1024)) return message;
  return { ...message, content: [{ type: "text", text: omit ? marker : excerpt(text, 1024) }] };
}

function renderParts(content: readonly ContentPart[]): string {
  return content
    .map((part) => {
      if (part.type === "text" || part.type === "reasoning") return part.text;
      if (part.type === "json") return JSON.stringify(part.value);
      return `[${part.type} content]`;
    })
    .join("\n");
}

function excerpt(text: string, limit: number): string {
  const characters = Array.from(text);
  return characters.length <= limit
    ? text
    : `${characters.slice(0, limit / 2).join("")}\n[… context shortened …]\n${characters.slice(-limit / 2).join("")}`;
}

function messageBytes(messages: readonly Message[]): number {
  return messages.reduce((total, message) => total + utf8Bytes(JSON.stringify(message)), 0);
}

import { createHash } from "node:crypto";
import { pendingServerToolInteractionIndex, type ContextSnapshot, type Message } from "../core/index.js";
import { utf8Bytes } from "../internal/utf8-bytes.js";
import type { ContextCompactionOptions, ContextCompactionStrategy } from "./compaction.js";
import { isInstructionDelta } from "./incremental-instructions.js";

/** @experimental */
export interface ShakeArtifact {
  readonly id: string;
  readonly kind: "tool-output" | "code-block";
  readonly text: string;
}

/** @experimental */
export interface ShakeCompactionOptions {
  readonly protectRecentTurns?: number;
  readonly cacheProtectedPrefixCount?: number;
  readonly minimumTokens?: number;
  /** Optional durable storage for removed content. Writes should be idempotent by artifact ID. */
  readonly storeArtifact?: (artifact: ShakeArtifact, signal?: AbortSignal) => string | Promise<string>;
}

const fence = /^( {0,3})(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?^ {0,3}\2[ 	]*(?=\r?$)/gmu;

/** @experimental */
export class ShakeCompactionStrategy implements ContextCompactionStrategy {
  readonly name = "shake";
  private readonly recent: number;
  private readonly prefix: number;
  private readonly minimumBytes: number;
  private readonly storeArtifact: ShakeCompactionOptions["storeArtifact"];

  constructor(options: ShakeCompactionOptions = {}) {
    this.recent = count(options.protectRecentTurns ?? 2, "protectRecentTurns");
    this.prefix = count(options.cacheProtectedPrefixCount ?? 0, "cacheProtectedPrefixCount");
    this.minimumBytes = 4 * Math.max(400, count(options.minimumTokens ?? 400, "minimumTokens"));
    this.storeArtifact = options.storeArtifact;
  }

  async compact(snapshot: Readonly<ContextSnapshot>, { signal }: ContextCompactionOptions = {}): Promise<Message[]> {
    const turns = snapshot.messages.flatMap((message, index) =>
      message.role === "user" && !isInstructionDelta(message) ? [index] : [],
    );
    const recentIndex = this.recent === 0 ? snapshot.messages.length : (turns.at(-this.recent) ?? 0);
    const protectedTail = pendingServerToolInteractionIndex(snapshot.messages) ?? snapshot.messages.length;
    const end = Math.min(recentIndex, protectedTail);
    const messages: Message[] = [];
    for (const [index, message] of snapshot.messages.entries()) {
      signal?.throwIfAborted();
      if (index < this.prefix || index >= end || message.role === "system" || isInstructionDelta(message)) {
        messages.push(message);
      } else if (message.role === "tool") {
        const text = JSON.stringify(message.content);
        if (utf8Bytes(text) < this.minimumBytes) {
          messages.push(message);
        } else {
          const pointer = await this.pointer("tool-output", text, signal);
          messages.push({ ...message, content: [{ type: "text", text: pointer }] });
        }
      } else {
        const content = await Promise.all(
          message.content.map(async (part) => {
            if (part.type !== "text") return part;
            let result = "";
            let position = 0;
            for (const block of part.text.matchAll(fence)) {
              const text = block[0];
              if (utf8Bytes(text) < this.minimumBytes) continue;
              result += part.text.slice(position, block.index) + (await this.pointer("code-block", text, signal));
              position = block.index + text.length;
            }
            return position === 0 ? part : { type: "text" as const, text: result + part.text.slice(position) };
          }),
        );
        messages.push({ ...message, content });
      }
    }
    return messages;
  }

  private async pointer(kind: ShakeArtifact["kind"], text: string, signal: AbortSignal | undefined): Promise<string> {
    const id = createHash("sha256").update(kind).update("\0").update(text).digest("hex");
    const location = await this.storeArtifact?.({ id, kind, text }, signal);
    signal?.throwIfAborted();
    return `[Earlier ${kind} offloaded, ${utf8Bytes(text)} bytes${location === undefined ? "" : `, artifact: ${location}`}]`;
  }
}

function count(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${field} must be a nonnegative integer`);
  return value;
}

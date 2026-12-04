import {
  pendingServerToolInteractionIndex,
  omitUndefined,
  type ContextSnapshot,
  type Message,
  type SystemMessage,
} from "../core/index.js";
import { positiveInteger } from "../internal/positive-integer.js";

import type { ContextCompactionOptions, ContextCompactionStrategy } from "./compaction.js";

/** @experimental */
export interface ContextSummaryRequest {
  readonly messages: readonly Message[];
  readonly signal?: AbortSignal;
  /** 触发压缩的 Run 身份；直接调用模型的压缩器据此获得可追踪的调用身份。 */
  readonly runId?: string;
  readonly step?: number;
}

/** @experimental */
export interface ContextSummarizer {
  summarize(request: ContextSummaryRequest): string | Promise<string>;
}

/** @experimental */
export interface SummaryTailOptions {
  readonly summarizer: ContextSummarizer;
  readonly keepRecentTurns?: number;
  readonly minimumPrefixMessages?: number;
}

/** @experimental */
export class SummaryTailStrategy implements ContextCompactionStrategy {
  readonly name = "summary-tail";

  private readonly summarizer: ContextSummarizer;
  private readonly keepRecentTurns: number;
  private readonly minimumPrefixMessages: number;

  constructor(options: SummaryTailOptions) {
    this.summarizer = options.summarizer;
    this.keepRecentTurns = positiveInteger(options.keepRecentTurns ?? 2, "keepRecentTurns");
    this.minimumPrefixMessages = positiveInteger(options.minimumPrefixMessages ?? 1, "minimumPrefixMessages");
  }

  async compact(
    snapshot: Readonly<ContextSnapshot>,
    options: ContextCompactionOptions = {},
  ): Promise<readonly Message[]> {
    const userIndexes = snapshot.messages
      .map((message, index) => (message.role === "user" && !isInstructionDelta(message) ? index : undefined))
      .filter((index): index is number => index !== undefined);
    if (userIndexes.length <= this.keepRecentTurns) return snapshot.messages;
    const firstRetainedTurn = userIndexes[userIndexes.length - this.keepRecentTurns];
    if (firstRetainedTurn === undefined) throw new Error("Missing retained turn");

    const boundary = Math.min(
      firstRetainedTurn,
      pendingServerToolInteractionIndex(snapshot.messages) ?? snapshot.messages.length,
    );
    const prefix = snapshot.messages.slice(0, boundary);
    if (prefix.length < this.minimumPrefixMessages) return snapshot.messages;

    const summary = (
      await this.summarizer.summarize(
        omitUndefined({
          messages: prefix,
          signal: options.signal,
          runId: options.runId,
          step: options.step,
        }),
      )
    ).trim();
    if (summary === "") {
      throw new Error("Context summarizer returned an empty summary");
    }

    const summaryMessage: SystemMessage = {
      role: "system",
      content: [
        {
          type: "text",
          text: `Earlier conversation summary:\n\n${summary}`,
        },
      ],
    };
    const compacted: Message[] = [summaryMessage, ...snapshot.messages.slice(boundary)];
    return serializedBytes(compacted) < serializedBytes(snapshot.messages) ? compacted : snapshot.messages;
  }
}

function serializedBytes(messages: readonly Message[]): number {
  return new TextEncoder().encode(JSON.stringify(messages)).byteLength;
}
import { isInstructionDelta } from "./incremental-instructions.js";

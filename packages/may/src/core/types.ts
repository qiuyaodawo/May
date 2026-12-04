/** @experimental */
export type JsonSchema = Readonly<Record<string, unknown>>;

/** @public */
export type MediaSource =
  { type: "url"; url: string } | { type: "base64"; mediaType: string; data: string } | { type: "file"; fileId: string };

/** @experimental */
export interface ImageData {
  readonly data: Uint8Array;
  readonly mediaType: string;
  readonly width: number;
  readonly height: number;
}

/** @experimental */
export interface MediaCapabilities {
  readonly images: boolean;
  readonly maxImageBytes: number;
  readonly mediaTypes: readonly string[];
}

/** @experimental */
export interface Citation {
  readonly type: "url";
  readonly url: string;
  readonly title?: string;
  readonly citedText?: string;
  /** UTF-16 code unit range inside the owning text part. */
  readonly range?: { readonly start: number; readonly end: number };
}

/** @experimental */
export interface ServerToolSource {
  readonly url: string;
  readonly title?: string;
  readonly published?: string;
}

/** @experimental */
export interface ServerToolCall {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly input?: unknown;
  readonly status: "pending" | "completed" | "failed";
  readonly sources?: readonly ServerToolSource[];
  readonly error?: { readonly code: string };
}

/** @public */
export type ContentPart =
  | { type: "text"; text: string; citations?: Citation[] }
  | { type: "reasoning"; text: string }
  | { type: "json"; value: unknown }
  | {
      type: "image";
      source: MediaSource;
      detail?: "auto" | "low" | "high";
    }
  | { type: "audio"; source: MediaSource }
  | { type: "file"; source: MediaSource; name?: string }
  | {
      /** Provider-neutral reference for custom adapters and resource systems. */
      type: "resource";
      uri: string;
      name?: string;
      mediaType?: string;
    };

/** @public */
export interface SystemMessage {
  role: "system";
  content: ContentPart[];
}

/** @public */
export interface UserMessage {
  role: "user";
  content: ContentPart[];
  /** Marks a chronological host instruction update in the active context. */
  readonly hostInstructionDelta?: true;
}

/** @public */
export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
  rawInput?: string;
}

/** @public */
export interface ModelState<Data = unknown> {
  /** Adapter-owned, namespaced, and versioned state identifier. */
  type: string;
  /** Opaque continuation data interpreted only by the owning adapter. */
  data: Data;
}

/** @public */
export interface AssistantMessage {
  role: "assistant";
  content: ContentPart[];
  toolCalls?: ToolCall[];
  serverToolCalls?: ServerToolCall[];
  continuation?: "server-tool-pause";
  /** Provider-specific continuation state that May persists but never reads. */
  modelState?: ModelState;
}

/** @public */
export interface ToolMessage {
  role: "tool";
  toolCallId: string;
  name: string;
  content: ContentPart[];
  isError?: boolean;
}

/** @public */
export type Message = SystemMessage | UserMessage | AssistantMessage | ToolMessage;

/** Index of the last assistant message when its server interaction is unfinished.
 * @experimental
 */
export function pendingServerToolInteractionIndex(messages: readonly Message[]): number | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role !== "assistant") continue;
    return message.continuation !== undefined || message.serverToolCalls?.some((call) => call.status === "pending")
      ? index
      : undefined;
  }
  return undefined;
}

/** @experimental */
export function hasPendingServerToolInteraction(messages: readonly Message[]): boolean {
  return pendingServerToolInteractionIndex(messages) !== undefined;
}

/** @experimental */
export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  reasoningTokens?: number;
  /** 明确每项 token 是否已经计入基础用量；缺失关系按 unknown 处理。 */
  tokenRelations?: {
    cachedRead?: UsageTokenRelation;
    cachedWrite?: UsageTokenRelation;
    reasoning?: UsageTokenRelation;
  };
  items?: readonly UsageItem[];
  completeness?: { readonly status: "complete" | "partial" | "unavailable"; readonly reason?: string };
  reportedCost?: { readonly amount: number; readonly currency: string; readonly source: string };
}

/** total 表示仅计入 totalTokens，inputTokens 和 outputTokens 均不包含该项目。
 * @experimental
 */
export type UsageTokenRelation = "input" | "output" | "total" | "none" | "unknown";

/** @experimental */
export interface UsageItem {
  readonly id: string;
  readonly quantity: number;
  readonly unit: string;
  /** cost 表示该项目已包含在 reportedCost 中。 */
  readonly includedIn: "input" | "output" | "cachedRead" | "cachedWrite" | "reasoning" | "cost" | "none" | "unknown";
}

/** @experimental */
export function textContent(text: string): ContentPart[] {
  return [{ type: "text", text }];
}

/** @experimental */
export function reasoningContent(text: string): ContentPart[] {
  return [{ type: "reasoning", text }];
}

/** @experimental */
export function userMessage(text: string): UserMessage {
  return { role: "user", content: textContent(text) };
}

/** Close a provider tool call when its run is cancelled before execution ends.
 * @experimental
 */
export function toolCancellationMessage(call: Readonly<ToolCall>, reason?: string): ToolMessage {
  return {
    role: "tool",
    toolCallId: call.id,
    name: call.name,
    isError: true,
    content: [
      {
        type: "json",
        value: {
          name: "RunCancelledError",
          message: reason ?? "Run was cancelled",
          code: "RUN_CANCELLED",
        },
      },
    ],
  };
}

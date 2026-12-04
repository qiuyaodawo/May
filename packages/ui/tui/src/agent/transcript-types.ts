import type { ContentPart, ToolCall } from "@sortedyuan/may/core";
import type { ApprovalDecision } from "@sortedyuan/may/permissions";
import type { SessionToolPresentation, SessionToolStatus } from "@sortedyuan/may/session";

/** @experimental */
export type TranscriptItem =
  UserTranscriptItem | AssistantTranscriptItem | ToolTranscriptItem | ApprovalTranscriptItem | NoticeTranscriptItem;

/** @experimental */
export interface UserTranscriptItem {
  readonly id: string;
  readonly kind: "user";
  readonly text: string;
  readonly timestamp: number;
}

/** @experimental */
export interface AssistantTranscriptItem {
  readonly content?: readonly ContentPart[];
  readonly id: string;
  readonly kind: "assistant";
  readonly runId: string;
  readonly step: number;
  readonly text: string;
  readonly reasoning: string;
  readonly status: "streaming" | "completed" | "interrupted";
  readonly timestamp: number;
}

/** @experimental */
export interface ToolTranscriptItem {
  readonly content?: readonly ContentPart[];
  readonly id: string;
  readonly kind: "tool";
  readonly runId: string;
  readonly step: number;
  readonly call: ToolCall;
  readonly status: SessionToolStatus;
  readonly streamedOutput: string;
  readonly progress: readonly string[];
  readonly output?: unknown;
  readonly error?: string;
  /** Value produced by the store's `ToolPresentationProjector`; tool renderers interpret it. */
  readonly presentation?: unknown;
  readonly timestamp: number;
}

/**
 * Display data for one tool call, decoded from application-owned presentation metadata.
 * @experimental
 */
export interface ToolPresentationProjection {
  /** Names the tool call when the presentation arrives before the call itself. */
  readonly toolName: string;
  readonly input: unknown;
  readonly value: unknown;
}

/**
 * Decodes saved or live tool presentation metadata. Returning `undefined` leaves the transcript unchanged.
 * @experimental
 */
export type ToolPresentationProjector = (
  presentation: SessionToolPresentation,
) => ToolPresentationProjection | undefined;

/** @experimental */
export interface TranscriptStoreOptions {
  /** Defaults to the projector for the standard May coding tools. */
  readonly toolPresentationProjector?: ToolPresentationProjector;
}

/** @experimental */
export interface ApprovalTranscriptItem {
  readonly id: string;
  readonly kind: "approval";
  readonly requestId: string;
  readonly toolName: string;
  readonly input: unknown;
  readonly status: "pending" | "resolved" | "cancelled";
  readonly decision?: ApprovalDecision;
  readonly scopeDescription?: string;
  readonly scopeId?: string;
  readonly reason?: string;
  readonly timestamp: number;
}

/** @experimental */
export interface NoticeTranscriptItem {
  readonly id: string;
  readonly kind: "notice";
  readonly level: "info" | "warning" | "error";
  readonly text: string;
  readonly timestamp: number;
}

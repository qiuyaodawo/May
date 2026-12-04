import type { MayEvent, ToolCall, UserMessage } from "@sortedyuan/may/core";
import type { PermissionEvent } from "@sortedyuan/may/permissions";
import { SessionTranscriptReader, type SessionEvent, type SessionToolPresentation } from "@sortedyuan/may/session";
import { createCodingToolPresentationProjector } from "./tool-renderers.js";
import {
  assistantId,
  contentText,
  projectMayEvent,
  projectPermissionEvent,
  projectRecordedEvent,
  toolId,
  type TranscriptProjectionSink,
} from "./transcript-projector.js";
import type {
  ApprovalTranscriptItem,
  AssistantTranscriptItem,
  NoticeTranscriptItem,
  ToolPresentationProjection,
  ToolPresentationProjector,
  ToolTranscriptItem,
  TranscriptItem,
  TranscriptStoreOptions,
  UserTranscriptItem,
} from "./transcript-types.js";

export type {
  ApprovalTranscriptItem,
  AssistantTranscriptItem,
  NoticeTranscriptItem,
  ToolPresentationProjection,
  ToolPresentationProjector,
  ToolTranscriptItem,
  TranscriptItem,
  TranscriptStoreOptions,
  UserTranscriptItem,
};

/** @experimental */
export type TranscriptListener = (store: TranscriptStore) => void;

/**
 * Mutable terminal projection of durable session history and live May events.
 *
 * Product-specific events stay outside this package: applications can reset the
 * projection and append notices or tool presentations through the explicit
 * methods below.
 * @experimental
 */
export class TranscriptStore {
  private readonly toolPresentationProjector: ToolPresentationProjector;
  private values: TranscriptItem[] = [];
  private readonly listeners = new Set<TranscriptListener>();
  private localSequence = 0;
  private currentSessionId: string | undefined;
  private latestReplyId: string | undefined;
  private readonly transcriptReader = new SessionTranscriptReader();
  private readonly approvalTools = new Map<string, string>();
  private readonly cancelledApprovals = new Set<string>();
  private readonly sink: TranscriptProjectionSink;

  constructor(options: TranscriptStoreOptions = {}) {
    this.toolPresentationProjector = options.toolPresentationProjector ?? createCodingToolPresentationProjector();
    this.sink = {
      clearLatestReply: () => {
        this.latestReplyId = undefined;
      },
      setLatestReply: (id) => {
        this.latestReplyId = id;
      },
      append: (item) => this.append(item),
      replace: (id, update) => this.replace(id, update),
      settle: (runId) => this.settle(runId),
      trackApprovalTool: (requestId, toolItemId) => {
        this.approvalTools.set(requestId, toolItemId);
      },
      settleApproval: (event) => this.settleApproval(event),
      consumeCancelledApproval: (toolItemId) => {
        const had = this.cancelledApprovals.has(toolItemId);
        this.cancelledApprovals.delete(toolItemId);
        return had;
      },
      ensureAssistant: (event) => this.ensureAssistant(event),
      updateAssistant: (event, update) => this.updateAssistant(event, update),
      ensureTool: (runId, step, call, timestamp) => this.ensureTool(runId, step, call, timestamp),
      updateTool: (runId, callId, update, step, call, timestamp) =>
        this.updateTool(runId, callId, update, step, call, timestamp),
      appendNoticeItem: (id, level, text, timestamp) => this.appendNoticeItem(id, level, text, timestamp),
      appendHistoryTool: (item) => this.appendHistoryTool(item),
      projectToolPresentation: (event, timestamp) => this.projectToolPresentation(event, timestamp),
    };
  }

  /** 当前轮次完成后可供阅读的最终正文。 */
  get latestReply(): AssistantTranscriptItem | undefined {
    const item = this.values.find((item) => item.id === this.latestReplyId);
    return item?.kind === "assistant" &&
      (item.text.trim() !== "" || item.content?.some((part) => part.type === "image"))
      ? item
      : undefined;
  }

  get items(): readonly TranscriptItem[] {
    return this.values;
  }

  get sessionId(): string | undefined {
    return this.currentSessionId;
  }

  subscribe(listener: TranscriptListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  reset(sessionId?: string): void {
    this.values = [];
    this.latestReplyId = undefined;
    this.transcriptReader.reset();
    this.approvalTools.clear();
    this.cancelledApprovals.clear();
    this.currentSessionId = sessionId;
    this.changed();
  }

  appendUser(message: string | UserMessage, timestamp = Date.now()): void {
    this.latestReplyId = undefined;
    const text = typeof message === "string" ? message : contentText(message.content, "text");
    this.append({
      id: `user:local:${++this.localSequence}`,
      kind: "user",
      text,
      timestamp,
    });
    this.changed();
  }

  appendNotice(level: NoticeTranscriptItem["level"], text: string, timestamp = Date.now()): void {
    this.appendNoticeItem(`notice:local:${++this.localSequence}`, level, text, timestamp);
    this.changed();
  }

  /** Attach application-produced display data to a tool call. */
  attachToolPresentation(
    runId: string,
    step: number,
    toolCallId: string,
    projection: ToolPresentationProjection,
    timestamp = Date.now(),
  ): void {
    this.projectToolPresentationValue(runId, step, toolCallId, projection, timestamp);
    this.changed();
  }

  appendToolPresentation(presentation: SessionToolPresentation, timestamp = Date.now()): void {
    this.projectToolPresentation(presentation, timestamp);
    this.changed();
  }

  loadHistory(events: readonly SessionEvent[]): void {
    this.values = [];
    this.latestReplyId = undefined;
    this.transcriptReader.reset();
    this.approvalTools.clear();
    this.cancelledApprovals.clear();
    this.currentSessionId = events[0]?.sessionId ?? this.currentSessionId;
    for (const event of events) this.projectSessionEvent(event);
    this.changed();
  }

  applyMayEvent(event: MayEvent): void {
    projectMayEvent(this.sink, event);
    this.changed();
  }

  applyPermissionEvent(event: PermissionEvent): void {
    projectPermissionEvent(this.sink, event);
    this.changed();
  }

  applySessionEvent(event: SessionEvent): void {
    this.currentSessionId = event.sessionId;
    this.projectSessionEvent(event);
    this.changed();
  }

  private projectToolPresentationValue(
    runId: string,
    step: number,
    toolCallId: string,
    projection: ToolPresentationProjection,
    timestamp: number,
  ): void {
    this.ensureTool(runId, step, { id: toolCallId, name: projection.toolName, input: projection.input }, timestamp);
    this.replace(toolId(runId, toolCallId), (item) =>
      item.kind === "tool" ? { ...item, presentation: projection.value } : item,
    );
  }

  private projectSessionEvent(event: SessionEvent): void {
    for (const entry of this.transcriptReader.read(event)) {
      if (entry.type === "user-message") {
        this.latestReplyId = undefined;
        this.append({
          id: entry.source === "steering" ? entry.id : `history:${entry.seq}`,
          kind: "user",
          text: contentText(entry.message.content, "text"),
          timestamp: entry.timestamp,
        });
      } else projectRecordedEvent(this.sink, entry.event);
    }
  }

  private settle(runId: string): void {
    this.values = this.values.flatMap((item) => {
      if ((item.kind !== "tool" && item.kind !== "assistant") || item.runId !== runId) return [item];
      if (item.kind === "tool") return [item.status === "running" ? { ...item, status: "unknown" as const } : item];
      if (item.status !== "streaming") return [item];
      return item.text === "" && item.reasoning === "" ? [] : [{ ...item, status: "interrupted" as const }];
    });
  }

  private settleApproval(event: { type: "approval.resolved" | "approval.cancelled"; requestId: string }): void {
    const id = this.approvalTools.get(event.requestId);
    if (id !== undefined && event.type === "approval.cancelled") this.cancelledApprovals.add(id);
    this.approvalTools.delete(event.requestId);
  }

  private ensureAssistant(event: { runId: string; step: number; timestamp: number }): void {
    const id = assistantId(event.runId, event.step);
    if (this.values.some((item) => item.id === id)) return;
    this.append({
      id,
      kind: "assistant",
      runId: event.runId,
      step: event.step,
      text: "",
      reasoning: "",
      status: "streaming",
      timestamp: event.timestamp,
    });
  }

  private updateAssistant(
    event: { runId: string; step: number; timestamp: number },
    update: (item: AssistantTranscriptItem) => AssistantTranscriptItem,
  ): void {
    this.ensureAssistant(event);
    this.replace(assistantId(event.runId, event.step), (item) => (item.kind === "assistant" ? update(item) : item));
  }

  private ensureTool(runId: string, step: number, call: ToolCall, timestamp: number): void {
    const id = toolId(runId, call.id);
    if (this.values.some((item) => item.id === id)) return;
    this.append({
      id,
      kind: "tool",
      runId,
      step,
      call,
      status: "running",
      streamedOutput: "",
      progress: [],
      timestamp,
    });
  }

  private updateTool(
    runId: string,
    callId: string,
    update: (item: ToolTranscriptItem) => ToolTranscriptItem,
    step: number,
    call: ToolCall,
    timestamp: number,
  ): void {
    this.ensureTool(runId, step, call, timestamp);
    this.replace(toolId(runId, callId), (item) => (item.kind === "tool" ? update(item) : item));
  }

  private appendNoticeItem(id: string, level: NoticeTranscriptItem["level"], text: string, timestamp: number): void {
    this.append({ id, kind: "notice", level, text, timestamp });
  }

  private projectToolPresentation(event: SessionToolPresentation, timestamp: number): void {
    const projection = this.toolPresentationProjector(event);
    if (projection) this.projectToolPresentationValue(event.runId, event.step, event.toolCallId, projection, timestamp);
  }

  private appendHistoryTool(item: ToolTranscriptItem): void {
    const existing = this.values.find((value) => value.id === item.id);
    this.append(
      existing?.kind === "tool" && existing.presentation !== undefined
        ? { ...item, presentation: existing.presentation }
        : item,
    );
  }

  private append(item: TranscriptItem): void {
    const index = this.values.findIndex((value) => value.id === item.id);
    if (index >= 0) this.values[index] = item;
    else this.values.push(item);
  }

  private replace(id: string, update: (item: TranscriptItem) => TranscriptItem): boolean {
    const index = this.values.findIndex((item) => item.id === id);
    const current = index >= 0 ? this.values[index] : undefined;
    if (current === undefined) return false;
    this.values[index] = update(current);
    return true;
  }

  private changed(): void {
    for (const listener of this.listeners) listener(this);
  }
}

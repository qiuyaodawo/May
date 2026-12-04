import type {
  AssistantMessage,
  ContentPart,
  MayEvent,
  ServerToolCall,
  ToolCall,
  UserMessage,
} from "@sortedyuan/may/core";
import { omitUndefined } from "@sortedyuan/may/core";
import type { ApprovalRequest, PermissionEvent } from "@sortedyuan/may/permissions";
import {
  isSessionRunTerminalEvent,
  sessionToolFailureStatus,
  type SessionEvent,
  type SessionToolPresentation,
  type SessionToolStatus,
  type SessionTranscriptEntry,
} from "@sortedyuan/may/session";
import type {
  ApprovalTranscriptItem,
  AssistantTranscriptItem,
  NoticeTranscriptItem,
  ToolTranscriptItem,
  TranscriptItem,
} from "./transcript-types.js";

export interface TranscriptProjectionSink {
  clearLatestReply(): void;
  setLatestReply(id: string): void;
  append(item: TranscriptItem): void;
  replace(id: string, update: (item: TranscriptItem) => TranscriptItem): boolean;
  settle(runId: string): void;
  trackApprovalTool(requestId: string, toolItemId: string): void;
  settleApproval(event: { type: "approval.resolved" | "approval.cancelled"; requestId: string }): void;
  consumeCancelledApproval(toolItemId: string): boolean;
  ensureAssistant(event: { runId: string; step: number; timestamp: number }): void;
  updateAssistant(
    event: { runId: string; step: number; timestamp: number },
    update: (item: AssistantTranscriptItem) => AssistantTranscriptItem,
  ): void;
  ensureTool(runId: string, step: number, call: ToolCall, timestamp: number): void;
  updateTool(
    runId: string,
    callId: string,
    update: (item: ToolTranscriptItem) => ToolTranscriptItem,
    step: number,
    call: ToolCall,
    timestamp: number,
  ): void;
  appendNoticeItem(id: string, level: NoticeTranscriptItem["level"], text: string, timestamp: number): void;
  appendHistoryTool(item: ToolTranscriptItem): void;
  projectToolPresentation(event: SessionToolPresentation, timestamp: number): void;
}

export function projectMayEvent(sink: TranscriptProjectionSink, event: MayEvent): void {
  switch (event.type) {
    case "run.started":
      sink.clearLatestReply();
      break;
    case "input.received":
      appendSteering(sink, event.runId, event.step, event.messages, event.timestamp);
      break;
    case "run.completed":
      completeReply(sink, event);
      break;
    case "model.started":
      sink.ensureAssistant(event);
      break;
    case "model.text.delta":
      sink.updateAssistant(event, (item) => ({ ...item, text: item.text + event.delta }));
      break;
    case "model.reasoning.delta":
      sink.updateAssistant(event, (item) => ({
        ...item,
        reasoning: item.reasoning + event.delta,
      }));
      break;
    case "model.server_tool.updated":
      projectServerTool(sink, event.call, event.timestamp);
      break;
    case "model.completed": {
      for (const call of event.message.serverToolCalls ?? []) projectServerTool(sink, call, event.timestamp);
      const completed = assistantContent(event.message);
      sink.updateAssistant(event, (item) => ({
        ...item,
        text: completed.text || item.text,
        content: completed.content,
        reasoning: completed.reasoning || item.reasoning,
        status: "completed",
      }));
      break;
    }
    case "model.retrying":
      sink.appendNoticeItem(
        `retry:${event.runId}:${event.seq}`,
        "warning",
        `Model request failed: ${event.error.message}; retrying ${event.attempt}/${event.maxAttempts}`,
        event.timestamp,
      );
      break;
    case "tool.started":
      sink.ensureTool(event.runId, event.step, event.call, event.timestamp);
      break;
    case "tool.output.delta":
      sink.updateTool(
        event.runId,
        event.call.id,
        (item) => ({
          ...item,
          streamedOutput: (item.streamedOutput + event.delta).slice(-65_536).replace(/^[\uDC00-\uDFFF]/u, ""),
        }),
        event.step,
        event.call,
        event.timestamp,
      );
      break;
    case "tool.progress":
      sink.updateTool(
        event.runId,
        event.call.id,
        (item) => ({
          ...item,
          progress: [...item.progress.slice(-63), event.message.slice(0, 4096)],
        }),
        event.step,
        event.call,
        event.timestamp,
      );
      break;
    case "tool.completed":
      sink.updateTool(
        event.runId,
        event.call.id,
        (item) => ({
          ...item,
          status: "completed",
          output: event.output,
          content: event.content,
        }),
        event.step,
        event.call,
        event.timestamp,
      );
      break;
    case "tool.failed": {
      const id = toolId(event.runId, event.call.id);
      const cancelled = sink.consumeCancelledApproval(id);
      sink.updateTool(
        event.runId,
        event.call.id,
        (item) => ({
          ...item,
          status: sessionToolFailureStatus(event.error, cancelled),
          error: event.error.message,
        }),
        event.step,
        event.call,
        event.timestamp,
      );
      break;
    }
    case "run.failed":
      sink.appendNoticeItem(
        `run:${event.runId}:failed`,
        "error",
        `Run failed: ${event.error.message}`,
        event.timestamp,
      );
      break;
    case "run.cancelled":
      sink.appendNoticeItem(
        `run:${event.runId}:cancelled`,
        "warning",
        `Run cancelled${event.reason === undefined ? "" : `: ${event.reason}`}`,
        event.timestamp,
      );
      break;
    case "step.started":
    case "step.completed":
    case "run.yielded":
    case "input.generated":
    case "run.budget.exceeded":
      break;
  }
  if (isSessionRunTerminalEvent(event)) sink.settle(event.runId);
}

export function projectPermissionEvent(sink: TranscriptProjectionSink, event: PermissionEvent): void {
  if (event.type === "approval.requested") {
    sink.trackApprovalTool(event.request.id, toolId(event.request.context.runId, event.request.context.toolCallId));
    sink.append(approvalItem(event.request, event.timestamp));
    return;
  }
  if (event.type !== "approval.resolved" && event.type !== "approval.cancelled") return;
  sink.settleApproval(event);
  sink.replace(`approval:${event.requestId}`, (item) => {
    if (item.kind !== "approval") return item;
    return event.type === "approval.resolved"
      ? { ...item, status: "resolved", decision: event.decision }
      : { ...item, status: "cancelled", ...omitUndefined({ reason: event.reason }) };
  });
}

export function projectRecordedEvent(
  sink: TranscriptProjectionSink,
  event: Extract<SessionTranscriptEntry, { type: "event" }>["event"],
): void {
  switch (event.type) {
    case "run.started":
      sink.clearLatestReply();
      break;
    case "run.completed":
      completeReply(sink, event);
      break;
    case "run.interrupted":
      sink.settle(event.runId);
      for (const item of event.recoveries) {
        sink.appendHistoryTool(
          historyTool(
            {
              ...event,
              type: "tool.failed",
              step: item.step,
              call: item.call,
              error: {
                name: "InterruptedToolError",
                message:
                  item.status === "unknown"
                    ? "Outcome unknown; inspect /recovery before continuing"
                    : "Not executed before interruption",
              },
            },
            item.status,
          ),
        );
      }
      sink.appendNoticeItem(
        `history:${event.seq}`,
        "warning",
        "Run interrupted. Inspect /recovery for unresolved tool outcomes.",
        event.timestamp,
      );
      break;
    case "assistant.completed": {
      for (const call of event.message.serverToolCalls ?? []) projectServerTool(sink, call, event.timestamp);
      const content = assistantContent(event.message);
      sink.append({
        id: assistantId(event.runId, event.step),
        kind: "assistant",
        runId: event.runId,
        step: event.step,
        text: content.text,
        content: content.content,
        reasoning: content.reasoning,
        status: "completed",
        timestamp: event.timestamp,
      });
      break;
    }
    case "tool.started":
      sink.ensureTool(event.runId, event.step, event.call, event.timestamp);
      break;
    case "tool.completed":
      sink.appendHistoryTool(historyTool(event, "completed"));
      break;
    case "tool.failed": {
      const id = toolId(event.runId, event.call.id);
      const cancelled = sink.consumeCancelledApproval(id);
      sink.appendHistoryTool(historyTool(event, sessionToolFailureStatus(event.error, cancelled)));
      break;
    }
    case "tool.presentation": {
      sink.projectToolPresentation(event, event.timestamp);
      break;
    }
    case "approval.requested":
      sink.trackApprovalTool(event.request.id, toolId(event.request.runId, event.request.toolCallId));
      sink.append({
        id: `approval:${event.request.id}`,
        kind: "approval",
        requestId: event.request.id,
        toolName: event.request.tool.name,
        input: event.request.input,
        ...(event.request.persistent === undefined
          ? {}
          : { scopeDescription: event.request.persistent.description, scopeId: event.request.persistent.scopeId }),
        status: "pending",
        timestamp: event.timestamp,
      });
      break;
    case "approval.resolved":
    case "approval.cancelled":
      applyHistoryApproval(sink, event);
      break;
    case "context.compacted":
      sink.appendNoticeItem(
        `history:${event.seq}`,
        "info",
        `Context compacted with ${event.strategy}: ${event.beforeMessageCount} → ${event.afterMessageCount} messages`,
        event.timestamp,
      );
      break;
    case "run.failed":
      sink.appendNoticeItem(`history:${event.seq}`, "error", `Run failed: ${event.error.message}`, event.timestamp);
      break;
    case "run.cancelled":
      sink.appendNoticeItem(
        `history:${event.seq}`,
        "warning",
        `Run cancelled${event.reason === undefined ? "" : `: ${event.reason}`}`,
        event.timestamp,
      );
      break;
    case "session.created":
    case "run.yielded":
    case "continuation.submitted":
    case "history.omitted":
    case "input.generated":
    case "model.attempt.completed":
    case "model.attempt.failed":
    case "model.attempt.started":
    case "model.request.defined":
    case "model.request.prepared":
    case "rule.created":
    case "rule.revoked":
    case "rule.used":
    case "run.budget.exceeded":
    case "run.settled":
    case "runtime.changed":
    case "runtime.state.saved":
    case "session.fork.ready":
    case "state.updated":
      break;
  }
  if (isSessionRunTerminalEvent(event) && "runId" in event) sink.settle(event.runId);
}

function applyHistoryApproval(
  sink: TranscriptProjectionSink,
  event: Extract<SessionEvent, { type: "approval.resolved" | "approval.cancelled" }>,
): void {
  sink.settleApproval(event);
  sink.replace(`approval:${event.requestId}`, (item) => {
    if (item.kind !== "approval") return item;
    return event.type === "approval.resolved"
      ? { ...item, status: "resolved", decision: event.decision }
      : { ...item, status: "cancelled", ...omitUndefined({ reason: event.reason }) };
  });
}

function appendSteering(
  sink: TranscriptProjectionSink,
  runId: string,
  step: number,
  messages: readonly UserMessage[],
  timestamp: number,
): void {
  sink.clearLatestReply();
  for (const [index, message] of messages.entries()) {
    sink.append({
      id: `steering:${runId}:${step}:${index}`,
      kind: "user",
      text: contentText(message.content, "text"),
      timestamp,
    });
  }
}

function completeReply(
  sink: TranscriptProjectionSink,
  event: Extract<MayEvent | SessionEvent, { type: "run.completed" }>,
): void {
  const step = event.result.steps;
  const content = assistantContent(event.result.message);
  sink.updateAssistant({ ...event, step }, (item) => ({
    ...item,
    text: content.text || item.text,
    content: content.content,
    reasoning: content.reasoning || item.reasoning,
    status: "completed",
  }));
  sink.setLatestReply(assistantId(event.runId, step));
}

function projectServerTool(sink: TranscriptProjectionSink, call: ServerToolCall, timestamp: number): void {
  const sources = (call.sources ?? []).map((source) => `${source.title ?? source.url} · ${source.url}`);
  const text = [
    `${call.name}: ${call.status}`,
    ...(call.input === undefined ? [] : [JSON.stringify(call.input)]),
    ...sources,
    ...(call.error ? [call.error.code] : []),
  ].join("\n");
  sink.appendNoticeItem(`server-tool:${call.id}`, call.status === "failed" ? "error" : "info", text, timestamp);
}

function approvalItem(request: ApprovalRequest, timestamp: number): ApprovalTranscriptItem {
  return {
    id: `approval:${request.id}`,
    kind: "approval",
    requestId: request.id,
    toolName: request.tool.name,
    input: request.input,
    ...(request.persistent === undefined
      ? {}
      : { scopeDescription: request.persistent.description, scopeId: request.persistent.scopeId }),
    status: "pending",
    timestamp,
  };
}

function historyTool(
  event: Extract<SessionEvent, { type: "tool.completed" | "tool.failed" }>,
  status: SessionToolStatus,
): ToolTranscriptItem {
  return {
    id: toolId(event.runId, event.call.id),
    kind: "tool",
    runId: event.runId,
    step: event.step,
    call: event.call,
    status,
    streamedOutput: "",
    progress: [],
    ...(event.type === "tool.completed"
      ? { output: event.output, ...(event.content ? { content: event.content } : {}) }
      : { error: event.error.message }),
    timestamp: event.timestamp,
  };
}

function assistantContent(message: AssistantMessage): {
  readonly content: readonly ContentPart[];
  readonly text: string;
  readonly reasoning: string;
} {
  return {
    content: message.content,
    text: contentText(message.content, "text") + searchSources(message),
    reasoning: contentText(message.content, "reasoning"),
  };
}

function searchSources(message: AssistantMessage): string {
  const sources = new Map<string, string>();
  for (const part of message.content)
    if (part.type === "text")
      for (const citation of part.citations ?? []) sources.set(citation.url, citation.title ?? citation.url);
  for (const call of message.serverToolCalls ?? [])
    for (const source of call.sources ?? []) sources.set(source.url, source.title ?? source.url);
  return sources.size ? `\n\nSources:\n${[...sources].map(([url, title]) => `${title} · ${url}`).join("\n")}` : "";
}

export function contentText(content: readonly ContentPart[], type: "text" | "reasoning"): string {
  return content.flatMap((part) => (part.type === type ? [part.text] : [])).join("");
}

export function assistantId(runId: string, step: number): string {
  return `assistant:${runId}:${step}`;
}

export function toolId(runId: string, callId: string): string {
  return `tool:${runId}:${callId}`;
}

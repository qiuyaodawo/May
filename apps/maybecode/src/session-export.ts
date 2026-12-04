import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname, isAbsolute, relative } from "node:path";
import { writeFileDurable } from "@sortedyuan/may/storage";
import type { Message, RunResult, ToolCall, Usage } from "@sortedyuan/may/core";
import type { SessionEvent } from "@sortedyuan/may/session";
import { createSessionExportMetadata, hasExportCredentialPrefix } from "@sortedyuan/ui-client";
import { commandFilePath } from "./command-files.js";

/** @experimental */
export interface SessionExportOptions {
  readonly workspace: string;
  readonly sessionId: string;
  readonly history: readonly SessionEvent[];
  readonly format?: "markdown" | "json";
  readonly sanitize?: boolean;
  readonly outputPath?: string;
}

/** @experimental */
export async function exportSessionTranscript(options: SessionExportOptions): Promise<string> {
  const format = options.format ?? "markdown";
  const fallback = `.test-output/session-${safeId(options.sessionId).replace(/[^a-z0-9_-]/giu, "-")}.${format === "json" ? "json" : "md"}`;
  const requested = options.outputPath ?? fallback;
  const path = isAbsolute(requested) ? relative(options.workspace, requested) : requested;
  const output = await commandFilePath(options.workspace, path);
  const sessionId = options.sanitize ? safeId(options.sessionId) : options.sessionId;
  const events = options.sanitize ? options.history.map(sanitizeEvent) : options.history;
  const body =
    format === "json"
      ? JSON.stringify(
          { ...createSessionExportMetadata("session-events", options.sanitize === true), sessionId, events },
          null,
          2,
        )
      : renderMarkdown(sessionId, events);
  await mkdir(dirname(output), { recursive: true });
  await commandFilePath(options.workspace, path);
  await writeFileDurable(output, body + "\n");
  return output;
}

function redact(kind: string, value: unknown): string {
  const hash = createHash("sha256")
    .update(JSON.stringify(value) ?? String(value))
    .digest("hex");
  return `[redacted:${kind}:${hash.slice(0, 8)}]`;
}

function safeId(value: string): string {
  return /^[a-z0-9][a-z0-9_-]{0,127}$/iu.test(value) && !hasExportCredentialPrefix(value)
    ? value
    : redact("identifier", value);
}

function safeToolName(name: string): string {
  return /^[a-z0-9][a-z0-9_.-]{0,127}$/iu.test(name) && !hasExportCredentialPrefix(name)
    ? name
    : redact("tool-name", name);
}

function safeModel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (
    !/^[a-z0-9][a-z0-9_.:-]*(?:\/[a-z0-9][a-z0-9_.:-]*)*$/iu.test(value) ||
    /^[a-z]:/iu.test(value) ||
    hasExportCredentialPrefix(value)
  )
    return redact("model", value);
  return value;
}

function sanitizeUsage(usage?: Usage) {
  if (usage === undefined) return undefined;
  const { inputTokens, outputTokens, totalTokens, cachedReadTokens, cachedWriteTokens, reasoningTokens } = usage;
  return { inputTokens, outputTokens, totalTokens, cachedReadTokens, cachedWriteTokens, reasoningTokens };
}

function sanitizeToolCall(call: ToolCall) {
  return { id: safeId(call.id), name: safeToolName(call.name), input: redact("tool-input", call.input) };
}

function sanitizeMessage(message: Message) {
  return {
    role: message.role,
    content: message.content.map((part) => redact(part.type, part)),
    ...(message.role === "assistant"
      ? {
          toolCalls: message.toolCalls?.map(sanitizeToolCall),
          serverToolCalls: message.serverToolCalls?.map((call) => ({
            id: safeId(call.id),
            name: safeToolName(call.name),
            status: call.status,
            input: redact("tool-input", call.input),
            sources: redact("tool-sources", call.sources),
          })),
        }
      : {}),
  };
}

function sanitizeResult(result: RunResult) {
  const { steps, modelCalls, toolCalls, finishReason, usage } = result;
  return {
    steps,
    modelCalls,
    toolCalls,
    finishReason,
    usage: sanitizeUsage(usage),
    message: sanitizeMessage(result.message),
  };
}

function sanitizeEvent(event: SessionEvent): Record<string, unknown> {
  const { type, timestamp, seq, sessionId, ...payload } = event;
  const base = {
    type,
    timestamp,
    seq,
    sessionId: safeId(sessionId),
    ...("runId" in event ? { runId: safeId(event.runId) } : {}),
  };
  if (event.type === "session.created") {
    return { ...base, metadata: redact("metadata", event.metadata) };
  }
  if (event.type === "state.updated" && event.key === "maybecode.model") {
    const value = event.value;
    if (typeof value === "object" && value !== null) {
      return {
        ...base,
        key: event.key,
        value: {
          model: safeModel("model" in value ? value.model : undefined),
          profile: safeModel("profile" in value ? value.profile : undefined),
          provider: safeModel("provider" in value ? value.provider : undefined),
          adapter: safeModel("adapter" in value ? value.adapter : undefined),
        },
      };
    }
  }
  if (event.type === "input.submitted" || event.type === "assistant.completed") {
    return {
      ...base,
      ...(event.type === "assistant.completed" ? { step: event.step, usage: sanitizeUsage(event.usage) } : {}),
      message: sanitizeMessage(event.message),
    };
  }
  if (event.type === "input.generated") {
    return {
      ...base,
      step: event.step,
      messages: event.messages.map(sanitizeMessage),
      reason: redact("reason", event.reason),
    };
  }
  if (event.type === "tool.started" || event.type === "tool.completed" || event.type === "tool.failed") {
    return {
      ...base,
      step: event.step,
      call: sanitizeToolCall(event.call),
      ...(event.type === "tool.completed"
        ? { output: redact("tool-output", event.output), usage: sanitizeUsage(event.usage) }
        : {}),
      ...(event.type === "tool.failed"
        ? { error: redact("tool-error", event.error), usage: sanitizeUsage(event.usage) }
        : {}),
    };
  }
  if (event.type === "run.completed" || event.type === "run.yielded")
    return { ...base, result: sanitizeResult(event.result) };
  return Object.keys(payload).length === 0 ? base : { ...base, data: redact("event", payload) };
}

function renderMarkdown(sessionId: string, events: readonly (SessionEvent | Record<string, unknown>)[]): string {
  const sections = [`# Session ${sessionId}`];
  for (const event of events) {
    const { type, timestamp, seq, message, ...detail } = { ...event } as Record<string, unknown>;
    const date = typeof timestamp === "number" ? new Date(timestamp).toISOString() : "";
    const label = type === "input.submitted" ? "User" : type === "assistant.completed" ? "Assistant" : String(type);
    sections.push(`## ${label}\n\n${date} · #${String(seq)}`);
    if (typeof message === "object" && message !== null && "content" in message && Array.isArray(message.content)) {
      for (const part of message.content as unknown[]) {
        if (typeof part === "string") sections.push(part);
        else if (
          typeof part === "object" &&
          part !== null &&
          "type" in part &&
          part.type === "text" &&
          "text" in part &&
          typeof part.text === "string"
        )
          sections.push(part.text);
        else sections.push(markdownJson(part));
      }
      const { role: _role, content: _content, ...rest } = { ...message } as Record<string, unknown>;
      Object.assign(detail, rest);
    }
    if (Object.keys(detail).length) sections.push(markdownJson(detail));
  }
  return sections.join("\n\n");
}

function markdownJson(value: unknown): string {
  const json = JSON.stringify(value, null, 2);
  return ["```json", json, "```"].join("\n");
}

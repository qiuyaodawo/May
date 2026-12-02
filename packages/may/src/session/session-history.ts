import { omitUndefined, type AssistantMessage, type Tool } from "../core/index.js";
import { positiveInteger } from "../internal/positive-integer.js";
import { utf8Bytes } from "../internal/utf8-bytes.js";
import {
  SESSION_EVENT_TYPES,
  sessionToolResultContent,
  type SessionEvent,
  type SessionEventType,
  type SessionHistoryPage,
  type SessionHistoryQuery,
} from "./index.js";
import { isModelVisibleSessionEventType, MODEL_VISIBLE_SESSION_EVENT_TYPES } from "./model-history.js";

/** @experimental */
export const DEFAULT_SESSION_HISTORY_MAX_EVENTS = 50;
/** @experimental */
export const DEFAULT_SESSION_HISTORY_MAX_OUTPUT_BYTES = 32 * 1024;
/** @experimental */
export const DEFAULT_SESSION_HISTORY_MAX_EVENT_BYTES = 8 * 1024;
const MINIMUM_SESSION_HISTORY_OUTPUT_BYTES = utf8Bytes(
  JSON.stringify({
    events: [],
    hasMore: true,
    nextSeq: Number.MAX_SAFE_INTEGER,
    outputTruncated: true,
  }),
);

/** @experimental */
export interface SessionHistorySource {
  queryHistory(query?: SessionHistoryQuery): Promise<SessionHistoryPage>;
}

/** @experimental */
export interface SessionHistoryToolOptions {
  readonly source: SessionHistorySource | (() => SessionHistorySource);
  readonly maxEvents?: number;
  readonly maxOutputBytes?: number;
  readonly maxEventBytes?: number;
}

/** @experimental */
export interface SessionHistoryToolInput extends SessionHistoryQuery {}

/** @experimental */
export interface SessionHistoryEntry {
  readonly seq: number;
  readonly timestamp: number;
  readonly type: SessionEventType;
  readonly event?: unknown;
  readonly preview?: string;
  readonly truncated?: boolean;
}

/** @experimental */
export interface SessionHistoryToolOutput {
  readonly events: readonly SessionHistoryEntry[];
  readonly hasMore: boolean;
  readonly nextSeq?: number;
  readonly outputTruncated: boolean;
}

/** @experimental */
export function createSessionHistoryTool(
  options: SessionHistoryToolOptions,
): Tool<SessionHistoryToolInput, SessionHistoryToolOutput> {
  const maxEvents = positiveInteger(options.maxEvents ?? DEFAULT_SESSION_HISTORY_MAX_EVENTS, "maxEvents");
  const maxOutputBytes = positiveInteger(
    options.maxOutputBytes ?? DEFAULT_SESSION_HISTORY_MAX_OUTPUT_BYTES,
    "maxOutputBytes",
  );
  if (maxOutputBytes < MINIMUM_SESSION_HISTORY_OUTPUT_BYTES) {
    throw new RangeError(`maxOutputBytes must be at least ${MINIMUM_SESSION_HISTORY_OUTPUT_BYTES}`);
  }
  const maxEventBytes = positiveInteger(
    options.maxEventBytes ?? DEFAULT_SESSION_HISTORY_MAX_EVENT_BYTES,
    "maxEventBytes",
  );
  if (maxEventBytes > maxOutputBytes) {
    throw new RangeError("maxEventBytes cannot exceed maxOutputBytes");
  }

  return {
    name: "session_history",
    workspaceEffect: "read",
    description:
      "Read a bounded page of durable events from the current session. " +
      "Use this after context compaction when details from earlier work are needed.",
    inputSchema: {
      type: "object",
      properties: {
        afterSeq: {
          type: "integer",
          minimum: 1,
          description: "Return events after this exclusive sequence number",
        },
        beforeSeq: {
          type: "integer",
          minimum: 1,
          description: "Return events before this exclusive sequence number",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: maxEvents,
          description: "Maximum number of events to return",
        },
        order: { type: "string", enum: ["asc", "desc"] },
        types: {
          type: "array",
          minItems: 1,
          uniqueItems: true,
          items: { type: "string", enum: [...MODEL_VISIBLE_SESSION_EVENT_TYPES] },
        },
      },
      additionalProperties: false,
    },
    parse(input) {
      return parseInput(input, maxEvents);
    },
    async execute(input, context) {
      throwIfAborted(context.signal);
      const source = typeof options.source === "function" ? options.source() : options.source;
      const page = await source.queryHistory({
        ...input,
        types: input.types ?? MODEL_VISIBLE_SESSION_EVENT_TYPES,
        limit: input.limit ?? maxEvents,
      });
      throwIfAborted(context.signal);
      return boundPage(page, maxOutputBytes, maxEventBytes);
    },
  };
}

function parseInput(input: unknown, maxEvents: number): SessionHistoryToolInput {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new TypeError("session_history input must be an object");
  }
  const value = input as Record<string, unknown>;
  const known = new Set(["afterSeq", "beforeSeq", "limit", "order", "types"]);
  for (const key of Object.keys(value)) {
    if (!known.has(key)) throw new TypeError(`session_history: unknown field ${key}`);
  }
  const afterSeq = optionalPositiveInteger(value.afterSeq, "afterSeq");
  const beforeSeq = optionalPositiveInteger(value.beforeSeq, "beforeSeq");
  if (afterSeq !== undefined && beforeSeq !== undefined && afterSeq >= beforeSeq) {
    throw new RangeError("session_history: afterSeq must be less than beforeSeq");
  }
  const limit = optionalPositiveInteger(value.limit, "limit");
  if (limit !== undefined && limit > maxEvents) {
    throw new RangeError(`session_history: limit cannot exceed ${maxEvents}`);
  }
  const order = value.order;
  if (order !== undefined && order !== "asc" && order !== "desc") {
    throw new TypeError('session_history: order must be "asc" or "desc"');
  }
  const types = parseTypes(value.types);
  return omitUndefined({ afterSeq, beforeSeq, limit, order, types });
}

function parseTypes(value: unknown): readonly SessionEventType[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError("session_history: types must be a non-empty array");
  }
  const known = new Set<string>(SESSION_EVENT_TYPES);
  const types: SessionEventType[] = [];
  for (const type of value) {
    if (typeof type !== "string" || !known.has(type)) {
      throw new TypeError(`session_history: unknown event type ${String(type)}`);
    }
    if (!isModelVisibleSessionEventType(type)) {
      throw new TypeError(`session_history: event type ${type} is not model-visible`);
    }
    if (!types.includes(type)) {
      types.push(type);
    }
  }
  return types;
}

function boundPage(page: SessionHistoryPage, maxOutputBytes: number, maxEventBytes: number): SessionHistoryToolOutput {
  const visibleEvents = page.events.filter((event) => isModelVisibleSessionEventType(event.type));
  const visiblePage: SessionHistoryPage =
    visibleEvents.length === page.events.length
      ? page
      : omitUndefined({
          events: visibleEvents,
          hasMore: page.hasMore,
          nextSeq: page.nextSeq ?? page.events[page.events.length - 1]?.seq,
        });
  const entries: SessionHistoryEntry[] = [];
  let outputTruncated = false;
  let cursorSeq: number | undefined;

  for (const [index, event] of visiblePage.events.entries()) {
    const entry = projectEvent(event, maxEventBytes);
    const candidate = createOutput(visiblePage, [...entries, entry], index + 1, false);
    if (utf8Bytes(JSON.stringify(candidate)) > maxOutputBytes) {
      const minimal: SessionHistoryEntry = {
        seq: event.seq,
        timestamp: event.timestamp,
        type: event.type,
        truncated: true,
      };
      const minimalOutput = createOutput(visiblePage, [...entries, minimal], index + 1, true);
      if (utf8Bytes(JSON.stringify(minimalOutput)) <= maxOutputBytes) {
        entries.push(minimal);
      } else if (entries.length === 0) {
        const skippedOutput = createOutput(visiblePage, entries, entries.length, true, event.seq);
        if (utf8Bytes(JSON.stringify(skippedOutput)) <= maxOutputBytes) {
          cursorSeq = event.seq;
        }
      }
      outputTruncated = true;
      break;
    }
    entries.push(entry);
  }

  const output = createOutput(visiblePage, entries, entries.length, outputTruncated, cursorSeq);
  if (utf8Bytes(JSON.stringify(output)) > maxOutputBytes) {
    throw new Error("session_history output exceeded its configured byte limit");
  }
  return output;
}

function createOutput(
  page: SessionHistoryPage,
  entries: readonly SessionHistoryEntry[],
  consumedEvents: number,
  outputTruncated: boolean,
  cursorSeq?: number,
): SessionHistoryToolOutput {
  const hasMore = page.hasMore || consumedEvents < page.events.length;
  const last = entries[entries.length - 1];
  const nextSeq = cursorSeq ?? last?.seq ?? page.nextSeq;
  return {
    events: entries,
    hasMore,
    ...(hasMore && nextSeq !== undefined ? { nextSeq } : {}),
    outputTruncated,
  };
}

/** Omit replacement views and host-only internals before returning history to a model.
 * @experimental
 */
export function sessionHistoryEventContent(event: SessionEvent): unknown {
  if (!isModelVisibleSessionEventType(event.type)) {
    return {
      type: event.type,
      sessionId: event.sessionId,
      seq: event.seq,
      timestamp: event.timestamp,
      omitted: true,
    };
  }
  if (event.type === "tool.completed") {
    const { output, ...details } = event;
    return { ...details, content: sessionToolResultContent(event) };
  }
  if (event.type === "context.compacted") {
    const { messages, ...details } = event;
    return {
      ...details,
      replacementMessageCount: messages.length,
    };
  }
  if (event.type === "assistant.completed") {
    return {
      ...event,
      message: stripAssistantModelState(event.message),
    };
  }
  if (event.type === "run.completed" || event.type === "run.yielded") {
    return {
      ...event,
      result: {
        ...event.result,
        message: stripAssistantModelState(event.result.message),
      },
    };
  }
  return event;
}

function stripAssistantModelState(message: AssistantMessage): AssistantMessage {
  if (message.modelState === undefined) return message;
  const { modelState: _modelState, ...rest } = message;
  return rest;
}

function projectEvent(event: SessionEvent, maxEventBytes: number): SessionHistoryEntry {
  const projected = sessionHistoryEventContent(event);
  const serialized = JSON.stringify(projected);
  if (utf8Bytes(serialized) <= maxEventBytes) {
    return {
      seq: event.seq,
      timestamp: event.timestamp,
      type: event.type,
      event: projected,
    };
  }
  return {
    seq: event.seq,
    timestamp: event.timestamp,
    type: event.type,
    preview: truncateUtf8(serialized, maxEventBytes),
    truncated: true,
  };
}

function truncateUtf8(value: string, maxBytes: number): string {
  const suffix = "…[truncated]";
  const suffixBytes = utf8Bytes(suffix);
  if (suffixBytes >= maxBytes) return utf8Prefix(suffix, maxBytes);
  return `${utf8Prefix(value, maxBytes - suffixBytes)}${suffix}`;
}

function utf8Prefix(value: string, maxBytes: number): string {
  let bytes = 0;
  let end = 0;
  for (const character of value) {
    const characterBytes = utf8Bytes(character);
    if (bytes + characterBytes > maxBytes) break;
    bytes += characterBytes;
    end += character.length;
  }
  return value.slice(0, end);
}

function optionalPositiveInteger(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  return positiveInteger(value, `session_history: ${name}`);
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  const error = new Error(typeof signal.reason === "string" ? signal.reason : "session_history cancelled");
  error.name = "AbortError";
  throw error;
}

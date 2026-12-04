import type { AgentApplicationEvent } from "@sortedyuan/may";
import type { ContentPart } from "@sortedyuan/may/core";
import type { GatewayRpcOptions } from "./rpc-transport.js";
import type { AgentCapabilities } from "./types.js";

export interface RpcHandshake {
  protocolVersion: number;
  capabilities: AgentCapabilities;
  commands?: string[];
  telemetryVersion?: 1;
}

export function parseHandshake(value: unknown): RpcHandshake {
  const result = object(value, "handshake");
  if (result.protocolVersion !== 1) throw new Error("Unsupported Gateway RPC protocol version");
  if (result.telemetryVersion !== undefined && result.telemetryVersion !== 1)
    throw new Error("Unsupported Gateway RPC telemetry version");
  const { media, ...flags } = object(result.capabilities, "capabilities");
  const capability = (key: string): boolean => {
    const value = flags[key];
    if (typeof value !== "boolean") throw new Error(`RPC capability ${key} must be boolean`);
    return value;
  };
  if (
    !Array.isArray(media) ||
    !media.every(
      (value: unknown): value is string =>
        typeof value === "string" && ["image", "audio", "file", "video"].includes(value),
    ) ||
    new Set(media).size !== media.length
  )
    throw new Error("Invalid RPC media capabilities");
  if (
    result.commands !== undefined &&
    (!Array.isArray(result.commands) || result.commands.some((value) => typeof value !== "string" || !value))
  )
    throw new Error("Invalid RPC commands");
  return {
    protocolVersion: 1,
    capabilities: Object.freeze({
      cancel: capability("cancel"),
      steer: capability("steer"),
      resume: capability("resume"),
      delete: capability("delete"),
      approvals: capability("approvals"),
      collaboration: capability("collaboration"),
      media: [...media],
    }),
    ...(result.commands ? { commands: result.commands as string[] } : {}),
    ...(result.telemetryVersion === undefined ? {} : { telemetryVersion: 1 }),
  };
}

export function parseRpcOptions(value: unknown): GatewayRpcOptions {
  const options = object(value, "RPC options");
  if (options.transport !== "stdio" && options.transport !== "socket")
    throw new Error("RPC transport must be stdio or socket");
  for (const key of ["timeoutMs", "executionTimeoutMs"] as const)
    if (
      options[key] !== undefined &&
      (!Number.isSafeInteger(options[key]) || (options[key] as number) < (key === "timeoutMs" ? 1 : 0))
    )
      throw new Error(`Invalid RPC ${key}`);
  if (options.transport === "stdio") {
    string(options.command, "command");
    if (
      options.args !== undefined &&
      (!Array.isArray(options.args) || options.args.some((arg) => typeof arg !== "string" || arg.includes("\0")))
    )
      throw new Error("Invalid RPC command arguments");
    if (options.cwd !== undefined) string(options.cwd, "cwd");
    if (
      options.env !== undefined &&
      Object.values(object(options.env, "environment")).some(
        (value) => typeof value !== "string" || value.includes("\0"),
      )
    )
      throw new Error("Invalid RPC environment");
  } else if (options.path !== undefined) {
    string(options.path, "socket path");
    if (options.host !== undefined || options.port !== undefined)
      throw new Error("Specify a socket path or host and port");
  } else {
    if (!Number.isSafeInteger(options.port) || (options.port as number) < 1 || (options.port as number) > 65535)
      throw new Error("Invalid RPC socket port");
    if (options.host !== undefined) string(options.host, "socket host");
  }
  return structuredClone(options) as GatewayRpcOptions;
}

export function validateApplicationEvent(value: unknown): asserts value is AgentApplicationEvent {
  const event = object(value, "application event");
  switch (event.type) {
    case "run.event":
    case "permission.event": {
      const payload = object(event.event, "application event payload");
      string(payload.type, "event type");
      if (event.type === "run.event") string(payload.runId, "event run ID");
      if (!Number.isSafeInteger(payload.seq) || typeof payload.timestamp !== "number")
        throw new Error("Invalid RPC event sequence or timestamp");
      return;
    }
    case "tool.presentation": {
      const presentation = object(event.presentation, "tool presentation");
      string(presentation.runId, "presentation run ID");
      string(presentation.toolCallId, "presentation tool call ID");
      string(presentation.kind, "presentation kind");
      if (!Number.isSafeInteger(presentation.step) || !Number.isSafeInteger(presentation.version))
        throw new Error("Invalid RPC tool presentation");
      return;
    }
    case "context.compacted":
      string(event.strategy, "compaction strategy");
      object(event.before, "context before compaction");
      object(event.after, "context after compaction");
      return;
    case "context.compaction.failed": {
      string(event.strategy, "compaction strategy");
      object(event.before, "context before compaction");
      const error = object(event.error, "compaction error");
      string(error.name, "compaction error name");
      if (typeof error.message !== "string" || event.automatic !== true || typeof event.continuing !== "boolean")
        throw new Error("Invalid RPC compaction failure");
      return;
    }
    default:
      throw new Error("Unsupported RPC application event");
  }
}

export function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid RPC ${label}`);
  return value as Record<string, unknown>;
}

export function string(value: unknown, label: string): string {
  if (typeof value !== "string" || !value || value.includes("\0")) throw new Error(`Invalid RPC ${label}`);
  return value;
}

export function contentParts(value: unknown): ContentPart[] {
  if (!Array.isArray(value)) throw new Error("Invalid RPC result content");
  for (const item of value) {
    const part = object(item, "content part");
    if (part.type === "text" || part.type === "reasoning") {
      if (typeof part.text !== "string") throw new Error("Invalid RPC content text");
    } else if (["image", "file", "audio"].includes(String(part.type))) {
      const source = object(part.source, "media source");
      if (source.type === "base64") {
        string(source.mediaType, "media type");
        string(source.data, "media data");
      } else if (source.type === "url") string(source.url, "media URL");
      else if (source.type === "file") string(source.fileId, "file ID");
      else throw new Error("Invalid RPC media source type");
      if (part.name !== undefined) string(part.name, "file name");
    } else if (part.type === "resource") string(part.uri, "resource URI");
    else if (part.type !== "json") throw new Error("Invalid RPC content part type");
  }
  return value as ContentPart[];
}

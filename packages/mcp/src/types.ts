import type {
  CompleteRequestParams,
  CompleteResult,
  GetPromptResult,
  ReadResourceResult,
  Prompt,
  Resource,
  ResourceTemplateType,
  ServerCapabilities,
  Tool as ProtocolTool,
} from "@modelcontextprotocol/client";
import type { TraceContext } from "@sortedyuan/may/core";
import type { McpOAuthOptions } from "./oauth-options.js";
import type { McpInteractionOwner } from "./interactions.js";
import type { McpServerHostOptions } from "./host-services.js";

/** @experimental */
export type McpTransport = "stdio" | "streamable-http";

/** @experimental */
export interface McpServerBaseOptions {
  /** Stable configuration id used to namespace every remote tool. */
  readonly id: string;
  /** Whether failure to start this server aborts the whole pool. Defaults to true. */
  readonly required?: boolean;
  /** Per-request inactivity timeout. The SDK default is 60 seconds. */
  readonly requestTimeoutMs?: number;
  /** Absolute upper bound for a request, including progress notifications. */
  readonly maxTotalTimeoutMs?: number;
  /** SDK negotiation mode. Defaults to legacy for stdio, auto for HTTP. */
  readonly protocolMode?: "legacy" | "auto";
  readonly host?: McpServerHostOptions;
  /** Opt-in modern Tasks extension; requires a journal and advertised server support. */
  readonly tasks?: boolean;
}

/** @experimental */
export interface McpStdioServerOptions extends McpServerBaseOptions {
  /** Omission preserves the original stdio API. */
  readonly transport?: "stdio";
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  /** Explicit child-process environment additions. Values are never traced. */
  readonly env?: Readonly<Record<string, string>>;
  /** Maximum size of one protocol message. The SDK default is 10 MiB. */
  readonly maxBufferSize?: number;
  /** Retained tail of stderr used for diagnostics. Defaults to 16 KiB. */
  readonly stderrMaxBytes?: number;
}

/** @experimental */
export interface McpHttpServerOptions extends McpServerBaseOptions {
  readonly transport: "streamable-http";
  /** HTTPS endpoint; plaintext HTTP is allowed only for literal loopback hosts. */
  readonly url: string;
  /** Static headers, including optional authorization. Never included in diagnostics. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly auth?: McpOAuthOptions;
}

/** @experimental */
export type McpServerOptions = McpStdioServerOptions | McpHttpServerOptions;

/** @experimental */
export interface McpToolOutput {
  readonly _meta?: Readonly<Record<string, unknown>> | undefined;
  readonly content: readonly unknown[];
  readonly structuredContent?: unknown;
}

/** @experimental */
export interface McpDiagnostic {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  /** Sanitized, bounded recent stderr. It is never added to tracing spans. */
  readonly stderr?: string;
}

/** @experimental */
export type McpServerConnectionState = "connected" | "auth-required" | "failed" | "disconnected";

/** @experimental */
export interface McpServerStatus {
  readonly serverId: string;
  readonly transport: McpTransport;
  readonly protocolVersion?: string;
  readonly required: boolean;
  readonly state: McpServerConnectionState;
  readonly toolNames: readonly string[];
  readonly catalogRevision?: number;
  readonly catalogStale?: boolean;
  readonly catalogSubscription?: "active" | "partial" | "unavailable" | "legacy" | "not-advertised";
  /** Sanitized, bounded recent stderr, including non-fatal server logs. */
  readonly stderr?: string;
  readonly diagnostic?: McpDiagnostic;
}

interface McpClientEventBase {
  readonly seq: number;
  readonly timestamp: number;
  readonly serverId: string;
  readonly transport: McpTransport;
  readonly required: boolean;
}

/** @experimental */
export interface McpServerCatalog {
  readonly serverId: string;
  readonly revision: number;
  readonly capabilities: ServerCapabilities;
  readonly tools: readonly ProtocolTool[];
  readonly resources: readonly Resource[];
  readonly resourceTemplates: readonly ResourceTemplateType[];
  readonly prompts: readonly Prompt[];
}

/** @experimental */
export type McpClientEvent =
  | (McpClientEventBase & {
      readonly type: "mcp.server.connected";
      readonly toolNames: readonly string[];
    })
  | (McpClientEventBase & {
      readonly type: "mcp.server.catalog-updated";
      readonly revision: number;
      readonly toolNames: readonly string[];
    })
  | (McpClientEventBase & {
      readonly type: "mcp.server.failed";
      readonly diagnostic: McpDiagnostic;
    })
  | (McpClientEventBase & {
      readonly type: "mcp.server.disconnected";
    });

/** @experimental */
export interface McpOperationOptions {
  readonly owner?: McpInteractionOwner;
  readonly signal?: AbortSignal;
  readonly traceContext?: TraceContext;
}

/** @experimental */
export interface McpReadOptions extends McpOperationOptions {
  readonly cache?: "use" | "refresh" | "bypass";
}

/** @experimental */
export interface McpResourceRead {
  readonly serverId: string;
  readonly uri: string;
  readonly result: ReadResourceResult;
  readonly fromCache: boolean;
}

/** @experimental */
export interface McpPromptExpansion {
  readonly serverId: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, string>>;
  readonly result: GetPromptResult;
}

/** @experimental */
export type McpCompletionParams = Pick<CompleteRequestParams, "ref" | "argument" | "context">;
/** @experimental */
export type McpCompletion = CompleteResult["completion"];

/** @experimental */
export interface McpResourceSubscription {
  readonly serverId: string;
  readonly uri: string;
  /** Notification only. Updated data is never loaded or attached automatically. */
  readonly events: AsyncIterable<{ readonly type: "updated"; readonly serverId: string; readonly uri: string }>;
  readonly closed: Promise<"local" | "remote" | "connection-closed">;
  close(): Promise<void>;
}

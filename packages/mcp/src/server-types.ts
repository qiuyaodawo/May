import {
  type CallToolResult,
  type GetPromptResult,
  type Prompt,
  type ReadResourceResult,
  type Resource,
} from "@modelcontextprotocol/server";
import { type Tool, type ToolExecutor } from "@sortedyuan/may/core";

/** @experimental */
export interface MayMcpPrincipal {
  readonly id: string;
  readonly workspaceId: string;
  /** Unix milliseconds. Expired principals cannot continue pending operations. */
  readonly expiresAt?: number;
}
/** @experimental */
export interface MayMcpExportContext {
  readonly principal: MayMcpPrincipal;
  readonly workspaceId: string;
  readonly signal: AbortSignal;
}
/** @experimental */
export interface MayMcpToolExport {
  readonly tool: Tool;
  /** Explicit public projection: raw tool output is NEVER exported by default. */
  readonly result: (output: unknown) => CallToolResult | Promise<CallToolResult>;
}
/** @experimental */
export interface MayMcpResourceExport {
  readonly definition: Resource;
  readonly read: (context: MayMcpExportContext) => Promise<ReadResourceResult>;
}
/** @experimental */
export interface MayMcpPromptExport {
  readonly definition: Prompt;
  readonly get: (args: Readonly<Record<string, string>>, context: MayMcpExportContext) => Promise<GetPromptResult>;
}
/** @experimental */
export interface MayMcpServerOptions {
  /** Exact externally addressed endpoint. HTTPS, or literal loopback HTTP for local use. */
  readonly endpoint: string;
  readonly workspaceId: string;
  /** Validate credentials, audience, expiry/revocation; never trust request body owner labels. */
  readonly authenticate: (request: Request, signal: AbortSignal) => Promise<MayMcpPrincipal | undefined>;
  /** Mandatory per-method/per-target policy, also used to filter discovery. */
  readonly authorize: (
    context: MayMcpExportContext & { readonly method: string; readonly target?: string },
  ) => Promise<boolean>;
  readonly executor: ToolExecutor;
  readonly tools?: readonly MayMcpToolExport[];
  readonly resources?: readonly MayMcpResourceExport[];
  readonly prompts?: readonly MayMcpPromptExport[];
  /** Browser requests are denied unless their exact Origin is explicitly listed. No automatic CORS. */
  readonly allowedOrigins?: readonly string[];
  readonly requestTimeoutMs?: number;
  readonly legacy?: "reject" | "stateless";
}

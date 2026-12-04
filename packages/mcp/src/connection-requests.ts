import type { CallToolResult, Client, RequestOptions, Tool as ProtocolTool } from "@modelcontextprotocol/client";
import {
  endTraceSpan,
  omitUndefined,
  startTraceSpan,
  traceError,
  type ToolExecutionContext,
  type TraceAttributes,
  type Tracer,
} from "@sortedyuan/may/core";
import type { ConnectionTasks } from "./connection-tasks.js";
import { describeToolError, formatProgress } from "./connection-tools.js";
import { assertMcpContentSize, mcpToolResultContent } from "./content.js";
import { McpCredentialStoreError } from "./credentials.js";
import {
  McpCapabilityError,
  McpContentError,
  McpStaleToolError,
  McpToolCallError,
  McpToolReportedError,
} from "./errors.js";
import { mcpOwner, type McpHostClient } from "./host-client.js";
import { McpAuthenticationError } from "./oauth.js";
import { errorMessage, requestOptions, sanitizeDiagnosticText } from "./transport-support.js";
import { safeMcpTransportError } from "./transports.js";
import type { McpOperationOptions, McpServerOptions, McpToolOutput } from "./types.js";

interface RequestGuards {
  throwIfClosed(): void;
  checkAuthorization(): Promise<void>;
  isCurrentTool(definition: ProtocolTool, generation: string): boolean;
  isStale(): boolean;
  isIsolated(): boolean;
  needsLegacyIsolation(): boolean;
  isolate<T>(
    signal: AbortSignal,
    work: (requests: ConnectionRequests, generation: string, signal: AbortSignal) => Promise<T>,
  ): Promise<T>;
}

export class ConnectionRequests {
  private activeCalls = 0;

  constructor(
    private readonly options: McpServerOptions,
    private readonly client: McpHostClient,
    private readonly tasks: ConnectionTasks,
    private readonly lifetime: AbortSignal,
    private readonly tracer: Tracer | undefined,
    private readonly traceAttributes: TraceAttributes,
    private readonly onAvailability: (error?: Error) => void,
    private readonly guards: RequestGuards,
  ) {}

  get active(): boolean {
    return this.activeCalls > 0;
  }

  async callTool(
    definition: ProtocolTool,
    exposedName: string,
    input: Record<string, unknown>,
    context: ToolExecutionContext,
    generation: string,
  ): Promise<McpToolOutput> {
    this.guards.throwIfClosed();
    context.signal.throwIfAborted();
    if (!this.guards.isCurrentTool(definition, generation)) {
      throw new McpStaleToolError(this.options.id);
    }
    this.activeCalls++;
    const span = startTraceSpan(this.tracer, "may.mcp.tool.call", {
      ...omitUndefined({ parent: context.traceContext }),
      attributes: {
        ...this.traceAttributes,
        "may.step": context.step,
        "may.tool.name": exposedName,
        "may.tool.call_id": context.toolCallId,
        "may.mcp.tool.remote_name": definition.name,
      },
    });

    try {
      await this.guards.checkAuthorization();
      context.signal.throwIfAborted();
      const owner = mcpOwner(context.scope, context.runId, context.toolCallId);
      const request = {
        ...this.client.scope(requestOptions(this.options, context.signal), owner, this.lifetime, async () => {
          await this.guards.checkAuthorization();
          if (!this.guards.isCurrentTool(definition, generation)) throw new McpStaleToolError(this.options.id);
        }),
        resetTimeoutOnProgress: true,
        toolDefinition: definition,
        onprogress: (progress: Parameters<NonNullable<RequestOptions["onprogress"]>>[0]) =>
          context.report({ type: "progress", message: formatProgress(progress), data: progress }),
      };
      const result = await this.client.runScoped(
        request,
        () =>
          this.guards.needsLegacyIsolation()
            ? this.guards.isolate(request.signal, (requests, isolatedGeneration, signal) =>
                requests
                  .callTool(definition, exposedName, input, { ...context, signal }, isolatedGeneration)
                  .then((output) => ({ ...output, content: [...output.content] }) as CallToolResult),
              )
            : this.tasks.callTool(definition, input, owner, request),
        this.guards.isIsolated(),
      );
      context.signal.throwIfAborted();
      await this.guards.checkAuthorization();
      assertMcpContentSize(result);
      mcpToolResultContent(this.options.id, definition.name, result);
      if (result.isError === true) {
        throw new McpToolReportedError(this.options.id, definition.name, describeToolError(result));
      }

      this.onAvailability();
      endTraceSpan(span, { status: "ok" });
      return omitUndefined({
        content: result.content,
        _meta: result._meta,
        structuredContent: result.structuredContent,
      });
    } catch (error) {
      const safeError = safeMcpTransportError(error, this.options);
      endMcpSpan(span, safeError, context.signal);
      if (
        context.signal.aborted ||
        error instanceof McpToolReportedError ||
        error instanceof McpContentError ||
        error instanceof McpCapabilityError
      ) {
        throw error;
      }
      if (safeError instanceof McpAuthenticationError || safeError instanceof McpCredentialStoreError) {
        this.onAvailability(safeError);
        throw safeError;
      }
      throw new McpToolCallError(
        this.options.id,
        definition.name,
        errorMessage(safeError),
        safeError instanceof Error ? { cause: safeError } : undefined,
      );
    } finally {
      this.activeCalls--;
    }
  }

  async runCapability<T>(
    method: string,
    options: McpOperationOptions,
    work: (request: RequestOptions, client: Client) => Promise<T>,
    wholeTimeoutMs?: number,
  ): Promise<T> {
    this.guards.throwIfClosed();
    const signal = AbortSignal.any([this.lifetime, ...(options.signal === undefined ? [] : [options.signal])]);
    signal.throwIfAborted();
    if (this.guards.isStale())
      throw new McpCapabilityError(this.options.id, "catalog is stale; refresh or reconnect before using capabilities");
    this.activeCalls++;
    const span = startTraceSpan(
      this.tracer,
      `may.mcp.${method.replaceAll("/", ".")}`,
      omitUndefined({
        attributes: this.traceAttributes,
        parent: options.traceContext,
      }),
    );
    try {
      await this.guards.checkAuthorization();
      signal.throwIfAborted();
      const request = this.client.scope(
        { ...requestOptions(this.options, signal), ...omitUndefined({ maxTotalTimeout: wholeTimeoutMs }) },
        options.owner,
        this.lifetime,
        async () => {
          await this.guards.checkAuthorization();
          if (this.guards.isStale())
            throw new McpCapabilityError(this.options.id, "catalog changed during interaction; start a new operation");
        },
      );
      const result = await this.client.runScoped(
        request,
        () =>
          this.guards.needsLegacyIsolation() && ["resources/read", "prompts/get"].includes(method)
            ? this.guards.isolate(request.signal, (requests, _generation, signal) =>
                requests.runCapability(method, { ...options, signal }, work),
              )
            : work(request, this.client),
        this.guards.isIsolated(),
      );
      signal.throwIfAborted();
      await this.guards.checkAuthorization();
      endTraceSpan(span, { status: "ok" });
      return result;
    } catch (error) {
      const safe =
        error instanceof McpCapabilityError || error instanceof McpContentError
          ? error
          : safeMcpTransportError(error, this.options);
      endMcpSpan(span, safe, signal);
      if (signal.aborted) throw error;
      if (safe instanceof McpAuthenticationError || safe instanceof McpCredentialStoreError) this.onAvailability(safe);
      if (
        safe instanceof McpCapabilityError ||
        safe instanceof McpContentError ||
        safe instanceof McpAuthenticationError ||
        safe instanceof McpCredentialStoreError
      )
        throw safe;
      throw new McpCapabilityError(this.options.id, sanitizeDiagnosticText(errorMessage(safe), 2000));
    } finally {
      this.activeCalls--;
    }
  }
}

export function endMcpSpan(span: ReturnType<typeof startTraceSpan>, error: unknown, signal?: AbortSignal): void {
  endTraceSpan(span, {
    status: signal?.aborted === true ? "cancelled" : "error",
    error: traceError(error),
  });
}

import { openConnectionApp } from "./connection-apps.js";
import { catalogSubscription, listMcpCatalog } from "./connection-catalog.js";
import { LegacyIsolation } from "./connection-legacy.js";
import { ConnectionRequests, endMcpSpan } from "./connection-requests.js";
import { ConnectionTasks } from "./connection-tasks.js";
import { createTools } from "./connection-tools.js";
import { randomUUID } from "node:crypto";
import { StreamableHTTPClientTransport, type Tool as ProtocolTool } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
  BackgroundTaskGroup,
  endTraceSpan,
  omitUndefined,
  startTraceSpan,
  type Tool,
  type ToolExecutionContext,
  type TraceAttributes,
  type Tracer,
} from "@sortedyuan/may/core";

import {
  McpCatalogError,
  McpCapabilityError,
  McpStaleToolError,
  McpConnectionError,
  McpToolsListError,
} from "./errors.js";
import {
  McpAppSession,
  MCP_APPS_EXTENSION,
  MCP_APP_MIME,
  mcpToolVisibility,
  mcpAppUri,
  appError,
  type McpAppOpenOptions,
} from "./apps.js";
import { McpCapabilities } from "./capabilities.js";
import { McpHostClient } from "./host-client.js";
import { hostCapabilities } from "./host-services.js";
import type { McpTaskWaitOptions, McpTaskUpdateOptions } from "./task-runtime.js";
import { MCP_TASKS_EXTENSION, taskFailure } from "./tasks.js";
import { McpAuthenticationError } from "./oauth.js";
import { McpCredentialStoreError } from "./credentials.js";
import { createMcpTransport, safeMcpTransportError, validateMcpServerOptions } from "./transports.js";
import { BoundedStderrBuffer, errorMessage, requestOptions, sanitizeDiagnosticText } from "./transport-support.js";
import { fingerprint, freezeTree } from "./value-support.js";
import type { OpenMcpClientPoolOptions } from "./pool-types.js";
import type {
  McpOperationOptions,
  McpServerStatus,
  McpServerCatalog,
  McpServerOptions,
  McpToolOutput,
} from "./types.js";

const DEFAULT_CLIENT_INFO = { name: "may-mcp-client", version: "0.1.0" };
const DEFAULT_STDERR_MAX_BYTES = 16 * 1_024;

export class McpConnection {
  private closed = false;
  readonly capabilities: McpCapabilities;
  private readonly lifetime = new AbortController();
  private authorizationIdentity: string | undefined;
  private authorizeIdentity: (() => Promise<string>) | undefined;
  generation = randomUUID();
  private readonly installedTools = new Map<string, string>();
  private stale = true;
  catalogSubscription: NonNullable<McpServerStatus["catalogSubscription"]> = "not-advertised";
  private readonly requests: ConnectionRequests;
  private closing = false;
  private connected = false;
  private lastTransportError: Error | undefined;
  private catalog: McpServerCatalog | undefined;
  private isolatedLegacy = false;
  private parentGuard: (() => Promise<void>) | undefined;
  private readonly legacyIsolation: LegacyIsolation<McpConnection>;
  private readonly tasks: ConnectionTasks;
  private appOpening = 0;
  private readonly appSessions = new Set<McpAppSession>();
  private closeResult: Promise<void> | undefined;
  private readonly background = new BackgroundTaskGroup();

  private constructor(
    readonly options: McpServerOptions,
    private readonly client: McpHostClient,
    private readonly transport: ReturnType<typeof createMcpTransport>,
    private readonly stderr: BoundedStderrBuffer,
    private readonly tracer: Tracer | undefined,
    private readonly traceAttributes: TraceAttributes,
    private readonly onAvailability: (error?: Error) => void,
    private readonly poolOptions: OpenMcpClientPoolOptions,
  ) {
    this.capabilities = new McpCapabilities(client, options, (method, options, work) =>
      this.requests.runCapability(method, options, work),
    );
    this.legacyIsolation = new LegacyIsolation({
      serverId: options.id,
      currentCatalog: () => this.catalog,
      isStale: () => this.stale,
      checkAuthorization: () => this.checkAuthorization(),
      protocolVersion: () => this.protocolVersion(),
      open: async (signal, changed, guard) => {
        const isolated = await McpConnection.open(
          { ...options, protocolMode: "legacy" },
          { ...poolOptions, signal },
          () => {},
          changed,
        );
        isolated.isolatedLegacy = true;
        isolated.parentGuard = guard;
        return isolated;
      },
    });
    this.tasks = new ConnectionTasks(
      options,
      client,
      poolOptions.taskJournal,
      async (name) => {
        this.throwIfClosed();
        await this.checkAuthorization();
        const definition = this.catalog?.tools.find((tool) => tool.name === name);
        if (this.stale || definition === undefined) throw new McpStaleToolError(options.id);
        return definition;
      },
      () => this.authorizationIdentity,
      (method, options, work, timeout) => this.requests.runCapability(method, options, work, timeout),
    );
    this.requests = new ConnectionRequests(
      options,
      client,
      this.tasks,
      this.lifetime.signal,
      tracer,
      traceAttributes,
      onAvailability,
      {
        throwIfClosed: () => this.throwIfClosed(),
        checkAuthorization: () => this.checkAuthorization(),
        isCurrentTool: (definition, generation) =>
          generation === this.generation &&
          !this.stale &&
          this.installedTools.get(definition.name) === fingerprint(definition),
        isStale: () => this.stale,
        isIsolated: () => this.isolatedLegacy,
        needsLegacyIsolation: () => this.needsLegacyIsolation(),
        isolate: (signal, work) =>
          this.legacyIsolation.run(signal, (connection, childSignal) =>
            work(connection.requests, connection.generation, childSignal),
          ),
      },
    );
  }

  static async open(
    options: McpServerOptions,
    poolOptions: OpenMcpClientPoolOptions,
    onAvailability: (error?: Error) => void,
    onCatalogChanged: () => void,
  ): Promise<McpConnection> {
    validateMcpServerOptions(options);
    const client = new McpHostClient(poolOptions.clientInfo ?? DEFAULT_CLIENT_INFO, {
      capabilities: {
        ...hostCapabilities(options.host, poolOptions.interactions, poolOptions.hostServices),
        ...(poolOptions.apps === undefined
          ? {}
          : { extensions: { [MCP_APPS_EXTENSION]: { mimeTypes: [MCP_APP_MIME] } } }),
      },
      inputRequired: { autoFulfill: true, maxRounds: 8 },
      listMaxPages: 64,
      // Each connection owns a separate cache, including after reconnect/login.
      listChanged: Object.fromEntries(
        ["tools", "resources", "prompts"].map((kind) => [
          kind,
          {
            autoRefresh: false,
            debounceMs: 0,
            onChanged: onCatalogChanged,
          },
        ]),
      ),
      versionNegotiation: {
        mode: options.protocolMode ?? (options.transport === "streamable-http" ? "auto" : "legacy"),
        probe: {
          timeoutMs: Math.min(options.requestTimeoutMs ?? 60_000, options.maxTotalTimeoutMs ?? Infinity),
          maxRetries: 0,
        },
      },
    });
    client.configureHost(options.id, poolOptions.interactions, options.host, poolOptions.hostServices);
    const stderr = new BoundedStderrBuffer(
      options.transport === "streamable-http" ? 0 : (options.stderrMaxBytes ?? DEFAULT_STDERR_MAX_BYTES),
    );
    const transport = createMcpTransport(options, poolOptions.oauth);
    if (transport instanceof StdioClientTransport) {
      transport.stderr?.on("data", (chunk: unknown) => stderr.append(chunk));
    }
    const traceAttributes = {
      ...(poolOptions.traceAttributes ?? {}),
      "may.mcp.server": options.id,
      "may.mcp.transport": options.transport ?? "stdio",
    } as const;
    const span = startTraceSpan(poolOptions.tracer, "may.mcp.connect", {
      attributes: traceAttributes,
    });
    const connection = new McpConnection(
      options,
      client,
      transport,
      stderr,
      poolOptions.tracer,
      traceAttributes,
      onAvailability,
      poolOptions,
    );
    client.onerror = (error) => {
      connection.lastTransportError = safeMcpTransportError(error, options) as Error;
    };
    client.onclose = () => connection.handleClose();

    // SDK discovery precedes Protocol request registration. Close the raw
    // transport on cancellation so both HTTP probes and stdio siblings stop.
    let cancelledTransport: Promise<PromiseSettledResult<void>[]> | undefined;
    const abortConnect = () => {
      cancelledTransport ??= Promise.allSettled([transport.close()]);
    };
    poolOptions.signal?.addEventListener("abort", abortConnect, { once: true });
    try {
      poolOptions.signal?.throwIfAborted();
      await client.connect(transport, requestOptions(options, poolOptions.signal));
      poolOptions.signal?.throwIfAborted();
      endTraceSpan(span, {
        status: "ok",
        ...(!(transport instanceof StdioClientTransport) || transport.pid === null
          ? {}
          : { attributes: { "process.pid": transport.pid } }),
      });
      if (options.transport === "streamable-http" && options.auth !== undefined) {
        const oauth = poolOptions.oauth;
        if (oauth === undefined) throw new McpConnectionError(options.id, "OAuth credential manager is unavailable");
        connection.authorizeIdentity = () => oauth.authorizationIdentity(options);
        connection.authorizationIdentity = await connection.authorizeIdentity();
      }
      connection.connected = true;
      const advertised = client.getServerCapabilities();
      if (
        options.tasks &&
        (client.getNegotiatedProtocolVersion() !== "2026-07-28" ||
          advertised?.extensions?.[MCP_TASKS_EXTENSION] === undefined)
      )
        throw taskFailure(options.id, "endpoint does not support the enabled 2026-07-28 Tasks extension");
      const subscription = catalogSubscription(client, () => {
        connection.catalogSubscription = "unavailable";
        if (!connection.closed && !connection.closing) {
          connection.invalidate();
          onAvailability(
            new McpCatalogError(options.id, "catalog subscription ended; refresh or reconnect explicitly"),
          );
        }
      });
      connection.catalogSubscription = subscription.status;
      if (subscription.closed !== undefined) connection.own(subscription.closed);
      return connection;
    } catch (error) {
      const safeError = safeMcpTransportError(error, options);
      endMcpSpan(span, safeError, poolOptions.signal);
      await closeQuietly(client);
      poolOptions.signal?.throwIfAborted();
      const recentStderr = stderr.text();
      if (safeError instanceof McpAuthenticationError || safeError instanceof McpCredentialStoreError) throw safeError;
      throw new McpConnectionError(
        options.id,
        sanitizeDiagnosticText(errorMessage(safeError), 2_000),
        omitUndefined({
          cause: safeError instanceof Error ? safeError : undefined,
          stderr: recentStderr,
        }),
      );
    } finally {
      poolOptions.signal?.removeEventListener("abort", abortConnect);
      const closed = await cancelledTransport;
      const failed = closed?.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    }
  }

  invalidate(): void {
    for (const app of this.appSessions) app.close();
    this.stale = true;
    this.capabilities.invalidate();
  }

  updateCatalog(catalog: McpServerCatalog): void {
    this.catalog = catalog;
    this.capabilities.updateCatalog(catalog);
  }

  get busy(): boolean {
    return this.requests.active;
  }

  install(definitions: readonly ProtocolTool[]): readonly Tool[] {
    const tools = createTools(
      this,
      definitions.filter((tool) => mcpToolVisibility(tool, "model")),
    );
    this.installedTools.clear();
    for (const definition of definitions) this.installedTools.set(definition.name, fingerprint(definition));
    this.stale = false;
    return tools;
  }

  async discover(signal?: AbortSignal): Promise<Omit<McpServerCatalog, "revision" | "serverId">> {
    this.throwIfClosed();
    const span = startTraceSpan(this.tracer, "may.mcp.tools.list", { attributes: this.traceAttributes });
    try {
      await this.checkAuthorization();
      const catalog = await listMcpCatalog(this.client, this.options.id, requestOptions(this.options, signal));
      endTraceSpan(span, { status: "ok", attributes: { "may.mcp.tools.count": catalog.tools.length } });
      return freezeTree(structuredClone(catalog));
    } catch (error) {
      const safeError = safeMcpTransportError(error, this.options);
      endMcpSpan(span, safeError, signal);
      if (signal?.aborted === true) throw error;
      if (error instanceof McpCatalogError) throw error;
      if (safeError instanceof McpAuthenticationError || safeError instanceof McpCredentialStoreError) throw safeError;
      const recentStderr = this.stderr.text();
      throw new McpToolsListError(
        this.options.id,
        sanitizeDiagnosticText(errorMessage(safeError), 2_000),
        omitUndefined({
          stderr: recentStderr,
        }),
      );
    }
  }

  callTool(
    definition: ProtocolTool,
    exposedName: string,
    input: Record<string, unknown>,
    context: ToolExecutionContext,
    generation: string,
  ): Promise<McpToolOutput> {
    return this.requests.callTool(definition, exposedName, input, context, generation);
  }

  private async checkAuthorization(): Promise<void> {
    await this.parentGuard?.();
    if (this.authorizeIdentity === undefined) return;
    try {
      if ((await this.authorizeIdentity()) !== this.authorizationIdentity) {
        throw new McpCapabilityError(
          this.options.id,
          "authentication identity changed; reconnect before further operations",
        );
      }
    } catch (error) {
      this.invalidate();
      this.onAvailability(error as Error);
      throw error;
    }
  }

  private needsLegacyIsolation(): boolean {
    return (
      !this.isolatedLegacy &&
      this.poolOptions.interactions !== undefined &&
      this.options.host?.legacyRequests === "isolated" &&
      this.client.getProtocolEra() === "legacy"
    );
  }

  openApp(name: string, options: McpAppOpenOptions): Promise<McpAppSession> {
    if (this.appOpening + this.appSessions.size >= 16) return Promise.reject(appError());
    this.appOpening++;
    return this.openAppOwned(name, options).finally(() => {
      this.appOpening--;
    });
  }

  private async openAppOwned(name: string, options: McpAppOpenOptions): Promise<McpAppSession> {
    const host = this.poolOptions.apps;
    const catalog = this.catalog;
    const tool = catalog?.tools.find((entry) => entry.name === name);
    const uri = tool === undefined ? undefined : mcpAppUri(tool);
    const owner = options.owner;
    const lifetimeMs = options.lifetimeMs ?? 600_000;
    if (
      host === undefined ||
      catalog === undefined ||
      tool === undefined ||
      uri === undefined ||
      !owner?.workspaceId ||
      !owner.sessionId ||
      !Number.isSafeInteger(lifetimeMs) ||
      lifetimeMs < 1 ||
      lifetimeMs > 3_600_000 ||
      this.appSessions.size >= 16
    )
      throw appError();
    const signal = AbortSignal.any([
      this.lifetime.signal,
      AbortSignal.timeout(lifetimeMs),
      ...(options.signal === undefined ? [] : [options.signal]),
    ]);
    const trustedOwner = freezeTree(structuredClone(owner));
    const generation = this.generation;
    const guard = async () => {
      signal.throwIfAborted();
      this.throwIfClosed();
      await this.checkAuthorization();
      if (this.stale || this.generation !== generation || this.catalog?.revision !== catalog.revision) throw appError();
    };
    return openConnectionApp({
      host,
      catalog,
      tool,
      uri,
      owner: trustedOwner,
      signal,
      serverId: this.options.id,
      capabilities: this.capabilities,
      guard,
      createTool: (definition) => {
        const [exposed] = createTools(this, [definition]);
        if (exposed === undefined) throw appError();
        return exposed;
      },
      ownApp: (app) => {
        this.appSessions.add(app);
        app.signal.addEventListener("abort", () => this.appSessions.delete(app), { once: true });
      },
    });
  }

  taskOperation(
    action: "get" | "update" | "wait",
    id: string,
    options: McpOperationOptions & McpTaskWaitOptions & McpTaskUpdateOptions,
  ) {
    return this.tasks.taskOperation(action, id, options);
  }

  cancelTask(id: string, options: McpOperationOptions) {
    return this.tasks.cancelTask(id, options);
  }

  close(): Promise<void> {
    return (this.closeResult ??= this.closeOwned());
  }

  private async closeOwned(): Promise<void> {
    this.closing = true;
    this.closed = true;
    this.lifetime.abort("MCP connection is closing");
    for (const app of this.appSessions) app.close();
    await this.legacyIsolation.drain();
    await this.tasks.drain();
    const span = startTraceSpan(this.tracer, "may.mcp.disconnect", {
      attributes: this.traceAttributes,
    });
    try {
      const results = await Promise.allSettled([
        this.capabilities.close(),
        (async () => {
          try {
            if (this.transport instanceof StreamableHTTPClientTransport) await this.transport.terminateSession();
          } finally {
            await this.client.close();
          }
        })(),
      ]);
      await this.background.idle();
      const failed = results.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
      this.background.throwIfFailed();
      endTraceSpan(span, { status: "ok" });
    } catch (error) {
      const safeError = safeMcpTransportError(error, this.options);
      endMcpSpan(span, safeError);
      const recentStderr = this.stderr.text();
      throw new McpConnectionError(
        this.options.id,
        `disconnect failed: ${errorMessage(safeError)}`,
        omitUndefined({
          cause: safeError instanceof Error ? safeError : undefined,
          stderr: recentStderr,
        }),
      );
    }
  }

  protocolVersion(): string | undefined {
    return this.client.getNegotiatedProtocolVersion();
  }

  stderrText(): string | undefined {
    return this.stderr.text();
  }

  private throwIfClosed(): void {
    this.background.throwIfFailed();
    if (this.closed) throw new McpConnectionError(this.options.id, "connection is closed; reconnect the server");
  }

  private handleClose(): void {
    if (this.closing || this.closed || !this.connected) return;
    this.closed = true;
    this.lifetime.abort("MCP connection closed");
    this.own(this.capabilities.close());
    const recentStderr = this.stderr.text();
    const cause = this.lastTransportError;
    this.onAvailability(
      new McpConnectionError(
        this.options.id,
        cause === undefined
          ? "connection closed unexpectedly"
          : `connection closed unexpectedly: ${sanitizeDiagnosticText(cause.message, 2_000)}`,
        omitUndefined({ cause, stderr: recentStderr }),
      ),
    );
  }

  private own(operation: Promise<unknown>): void {
    this.background.track(operation);
  }
}

async function closeQuietly(client: McpHostClient): Promise<void> {
  try {
    await client.close();
  } catch {
    // Preserve the connection failure that caused cleanup.
  }
}

export async function closeConnectionQuietly(connection: McpConnection | undefined): Promise<void> {
  try {
    await connection?.close();
  } catch {
    // Preserve the startup failure that caused cleanup.
  }
}

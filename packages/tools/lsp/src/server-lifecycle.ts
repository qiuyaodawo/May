import type { CodingExecutionEnvironment, WorkspacePath } from "@sortedyuan/coding-tools";
import { AsyncStateSerializer } from "@sortedyuan/may/core";
import { createProtocolConnection, type ServerCapabilities } from "vscode-languageserver-protocol/node";
import {
  CancellationTokenSource,
  StreamMessageReader,
  StreamMessageWriter,
  ResponseError,
  Trace,
} from "vscode-jsonrpc/node";
import { LspProtocolError, LspServerExitedError, LspTimeoutError } from "./errors.js";
import { resolveServerCommand } from "./presets.js";
import { CLIENT_CAPABILITIES, registerClientHandlers, requireConnection, type ServerState } from "./server-session.js";
import { message, tail } from "./text.js";

interface ServerLifecycleOptions {
  readonly execution: CodingExecutionEnvironment;
  readonly servers: ReadonlyMap<string, ServerState>;
  readonly limits: {
    readonly maxServers: number;
    readonly startTimeoutMs: number;
    readonly requestTimeoutMs: number;
    readonly shutdownTimeoutMs: number;
  };
  readonly isClosed: () => boolean;
  readonly uri: (path: WorkspacePath) => string;
  readonly synchronize: (server: ServerState, signal: AbortSignal) => Promise<void>;
}

const SECRET_ENV_KEY_PATTERN = /(?:TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|APIKEY)/iu;

async function closedWithin(closed: Promise<void>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      closed.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(resolve, timeoutMs, false);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function sanitizeHostServerEnv(explicit?: Readonly<Record<string, string>>): Record<string, string> {
  const normalize = (key: string) => (process.platform === "win32" ? key.toUpperCase() : key);
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || SECRET_ENV_KEY_PATTERN.test(key)) continue;
    result[key] = value;
  }
  for (const [key, value] of Object.entries(explicit ?? {})) {
    const existing = Object.keys(result).find((entry) => normalize(entry) === normalize(key));
    if (existing !== undefined) delete result[existing];
    result[key] = value;
  }
  return result;
}

export class ServerLifecycle {
  private readonly lifecycle = new AsyncStateSerializer();

  constructor(private readonly options: ServerLifecycleOptions) {}

  private get limits(): ServerLifecycleOptions["limits"] {
    return this.options.limits;
  }

  private get servers(): ServerLifecycleOptions["servers"] {
    return this.options.servers;
  }

  private get closed(): boolean {
    return this.options.isClosed();
  }

  async close(): Promise<void> {
    await this.lifecycle.close();
    await Promise.all(
      [...this.servers.values()].map(async (server) => {
        await server.sync.close();
        await this.stop(server);
      }),
    );
  }

  async restart(serverId: string): Promise<void> {
    const server = this.servers.get(serverId);
    if (!server) throw new Error(`No configured server ${serverId}`);
    if (server.starting) await server.starting.catch(() => {});
    await this.stop(server);
    server.exits = 0;
    server.state = "stopped";
    delete server.lastError;
  }

  async ensure(server: ServerState): Promise<void> {
    if (this.closed) throw new Error("Language server manager is closed");
    server.used = Date.now();
    if (server.state === "failed")
      throw new LspServerExitedError(server.lastError ?? `Server ${server.definition.id} failed`);
    if (server.state === "running") return;
    if (server.starting) return server.starting;
    server.starting = this.lifecycle.run(async () => {
      const running = [...this.servers.values()].filter((candidate) => candidate.state === "running");
      if (running.length >= this.limits.maxServers) {
        const oldest = running.sort((a, b) => a.used - b.used)[0];
        if (oldest === undefined) throw new Error("No running server is available for eviction");
        await this.stop(oldest);
      }
      await this.start(server);
    });
    try {
      await server.starting;
    } finally {
      delete server.starting;
    }
  }

  private async start(server: ServerState): Promise<void> {
    server.state = "starting";
    server.stopping = false;
    const controller = new AbortController();
    server.controller = controller;
    try {
      const resolved = await resolveServerCommand(server.definition, this.options.execution);
      if (this.closed) throw new Error("Language server manager is closed");
      server.resolved = resolved;
      const env =
        this.options.execution.isolation.mode === "host"
          ? sanitizeHostServerEnv(server.definition.env)
          : server.definition.env;
      const child = this.options.execution.spawn(resolved.command, resolved.args, {
        cwd: this.options.execution.workspace,
        signal: controller.signal,
        stdin: "pipe",
        ...(env ? { env } : {}),
      });
      server.child = child;
      server.childClosed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      const { stderr, stdout, stdin } = child;
      if (stderr === null || stdout === null || stdin === null) {
        throw new LspProtocolError(`Server ${server.definition.id} requires piped stdin, stdout, and stderr`);
      }
      stderr.on("data", (data: Buffer) => {
        server.stderr = tail(server.stderr + data.toString());
      });
      const connection = createProtocolConnection(new StreamMessageReader(stdout), new StreamMessageWriter(stdin));
      server.connection = connection;
      await connection.trace(Trace.Messages, {
        log: (entry: string) => {
          server.logs = tail(server.logs + entry + "\n");
        },
      });
      const folder = {
        uri: this.options.uri({ absolute: this.options.execution.workspace, relative: "." }),
        name: "workspace",
      };
      registerClientHandlers(connection, server, this.options.execution.workspace, folder);
      child.on("error", (error) => {
        server.lastError = message(error);
      });
      let exited = false;
      const onExit = (code: number | null, signal: string | null) => {
        if (exited) return;
        exited = true;
        if (server.child !== child) return;
        if (!server.stopping) {
          server.exits = Date.now() - server.startedAt < 60000 ? server.exits + 1 : 1;
          server.lastError = `Server ${server.definition.id} exited (${code ?? signal}): ${server.stderr}`;
          server.state = server.exits >= 3 ? "failed" : "stopped";
        } else server.state = "stopped";
        connection.dispose();
        server.progress.clear();
        server.watchers.clear();
        server.knownFiles.clear();
        server.diagnostics.clear();
        for (const document of server.documents.values()) document.sentVersion = 0;
        for (const wake of server.waiters) wake();
      };
      child.once("exit", onExit);
      connection.onClose(() => {
        onExit(child.exitCode, child.signalCode);
        if (!server.stopping) controller.abort();
      });
      connection.listen();
      server.startedAt = Date.now();
      const result = await this.request<{ capabilities: ServerCapabilities }>(
        server,
        "initialize",
        {
          processId: this.options.execution.isolation.mode === "host" ? process.pid : null,
          clientInfo: { name: "may" },
          rootUri: folder.uri,
          workspaceFolders: [folder],
          initializationOptions: server.definition.initializationOptions,
          capabilities: CLIENT_CAPABILITIES,
        },
        controller.signal,
        this.limits.startTimeoutMs,
        false,
      );
      if (result.capabilities.positionEncoding && result.capabilities.positionEncoding !== "utf-16")
        throw new LspProtocolError(
          `Server ${server.definition.id} selected unsupported encoding ${result.capabilities.positionEncoding}`,
        );
      server.capabilities = result.capabilities;
      await connection.sendNotification("initialized", {});
      await connection.sendNotification("workspace/didChangeConfiguration", {
        settings: server.definition.settings ?? {},
      });
      server.generation++;
      server.state = "running";
    } catch (error) {
      server.lastError = message(error);
      controller.abort();
      if (server.exits < 3) server.state = "stopped";
      throw error;
    }
  }

  async request<T>(
    server: ServerState,
    method: string,
    params: unknown,
    signal: AbortSignal,
    timeout = this.limits.requestTimeoutMs,
    retry = true,
  ): Promise<T> {
    signal.throwIfAborted();
    const connection = requireConnection(server);
    const token = new CancellationTokenSource();
    let timedOut = false;
    let rejectCancellation: (error: unknown) => void = () => {};
    const cancelled = new Promise<never>((_accept, reject) => {
      rejectCancellation = reject;
    });
    const cancel = () => {
      token.cancel();
      rejectCancellation(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      token.cancel();
      rejectCancellation(
        new LspTimeoutError(
          `${method} timed out on ${server.definition.id}; progress: ${[...server.progress.values()].join(", ")}`,
        ),
      );
    }, timeout);
    try {
      return await Promise.race([connection.sendRequest<T>(method, params, token.token), cancelled]);
    } catch (error) {
      if (timedOut || signal.aborted) throw error;
      if (
        server.child?.exitCode !== null ||
        server.child?.signalCode !== null ||
        server.state === "failed" ||
        server.state === "stopped"
      )
        throw new LspServerExitedError(server.lastError ?? `Server ${server.definition.id} exited`, { cause: error });
      if (
        retry &&
        error instanceof ResponseError &&
        (error.code === -32801 ||
          (method === "textDocument/diagnostic" &&
            error.code === -32802 &&
            (error.data as { retriggerRequest?: boolean } | undefined)?.retriggerRequest === true))
      ) {
        await this.options.synchronize(server, signal);
        return this.request<T>(server, method, params, signal, timeout, false);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      token.dispose();
    }
  }

  private async stop(server: ServerState): Promise<void> {
    const child = server.child;
    const closed = server.childClosed;
    if (!child || !closed) return;
    server.stopping = true;
    if (child.exitCode === null && child.signalCode === null) {
      try {
        await this.request(
          server,
          "shutdown",
          null,
          new AbortController().signal,
          this.limits.shutdownTimeoutMs,
          false,
        );
      } catch (error) {
        server.lastError = message(error);
      }
      // Windows taskkill /T needs the server PID while it still owns its descendants.
      if (process.platform !== "win32" || this.options.execution.isolation.mode !== "host") {
        try {
          await server.connection?.sendNotification("exit");
        } catch (error) {
          server.lastError = message(error);
        }
        if (!(await closedWithin(closed, 2000))) server.controller?.abort();
      } else server.controller?.abort();
    }
    if (!(await closedWithin(closed, this.limits.shutdownTimeoutMs))) {
      server.lastError = `Server ${server.definition.id} did not exit and close within ${this.limits.shutdownTimeoutMs}ms after abort`;
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
    }
    server.connection?.dispose();
    server.state = "stopped";
  }
}

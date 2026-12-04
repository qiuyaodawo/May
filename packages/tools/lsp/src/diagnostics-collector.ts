import type { WorkspacePath, WorkspaceFileFeedbackTicket } from "@sortedyuan/coding-tools";
import { raceWithSignal } from "@sortedyuan/may/core";
import type { Diagnostic } from "vscode-languageserver-protocol/node";
import type { DeferredDiagnostics } from "./deferred-diagnostics.js";
import type { DocumentSync } from "./document-sync.js";
import { LspProtocolError, LspServerExitedError } from "./errors.js";
import type { ServerLifecycle } from "./server-lifecycle.js";
import { requireDocument, serverBusy, type ServerState } from "./server-session.js";
import { message } from "./text.js";
import type { FileDiagnostics, LanguageServerManagerOptions } from "./types.js";

interface DiagnosticsCollectorOptions {
  readonly lifecycle: ServerLifecycle;
  readonly documents: DocumentSync;
  readonly deferred: DeferredDiagnostics;
  readonly path: (input: string) => Promise<WorkspacePath>;
  readonly uri: (path: WorkspacePath) => string;
  readonly select: (path: WorkspacePath) => ServerState | undefined;
  readonly diagnosticSeverities: LanguageServerManagerOptions["diagnosticSeverities"];
  readonly limits: {
    readonly diagnosticsTimeoutMs: number;
    readonly inlineDiagnosticsMs: number;
    readonly maxEditDiagnostics: number;
    readonly requestTimeoutMs: number;
    readonly maxDiagnostics: number;
  };
}

export class DiagnosticsCollector {
  constructor(private readonly options: DiagnosticsCollectorOptions) {}

  private get limits(): DiagnosticsCollectorOptions["limits"] {
    return this.options.limits;
  }

  record(path: WorkspacePath, content: string): WorkspaceFileFeedbackTicket | undefined {
    const server = this.options.select(path);
    if (server === undefined) return undefined;
    const uri = this.options.uri(path);
    const previous = server.documents.get(uri);
    const version = (previous?.version ?? 0) + 1;
    server.documents.set(uri, {
      path,
      content,
      version,
      sentVersion: previous?.sentVersion ?? 0,
      used: Date.now(),
      pending: (previous?.pending ?? 0) + 1,
    });
    server.diagnostics.delete(uri);
    const sent = server.sync.run(async () => {
      try {
        await this.options.lifecycle.ensure(server);
        await this.options.documents.sendDocument(server, path, content, version, true);
      } finally {
        const document = server.documents.get(uri);
        if (document) document.pending--;
      }
    });
    void sent.catch((error: unknown) => {
      server.lastError = message(error);
    });
    const wait = this.options.deferred.record(uri, async (signal) => {
      await raceWithSignal(sent, signal);
      return this.collectDiagnostics(
        server,
        uri,
        version,
        signal,
        this.limits.diagnosticsTimeoutMs,
        this.limits.maxEditDiagnostics,
      );
    });
    return {
      result: async (signal) => ({ diagnostics: await wait(this.limits.inlineDiagnosticsMs, signal) }),
    };
  }
  async takeDeferredDiagnostics(input: string, signal: AbortSignal): Promise<FileDiagnostics> {
    const path = await this.options.path(input);
    signal.throwIfAborted();
    return this.options.deferred.take(this.options.uri(path));
  }
  async diagnostics(input: string, signal: AbortSignal): Promise<FileDiagnostics> {
    const path = await this.options.path(input);
    const server = await this.options.documents.prepare(path, signal);
    const uri = this.options.uri(path);
    const result = await this.collectDiagnostics(
      server,
      uri,
      requireDocument(server, uri).version,
      signal,
      this.limits.requestTimeoutMs,
      this.limits.maxDiagnostics,
    );
    this.options.deferred.baseline(uri, result);
    return result;
  }
  private async collectDiagnostics(
    server: ServerState,
    uri: string,
    version: number,
    signal: AbortSignal,
    timeout: number,
    maximum: number,
  ): Promise<FileDiagnostics> {
    if (server.documents.get(uri)?.version !== version)
      return { status: "pending", items: [], truncated: false, ...serverBusy(server) };
    if (server.capabilities.diagnosticProvider) {
      const response = await this.options.lifecycle.request<{ kind: "full" | "unchanged"; items?: Diagnostic[] }>(
        server,
        "textDocument/diagnostic",
        { textDocument: { uri } },
        signal,
        timeout,
      );
      if (server.documents.get(uri)?.version !== version)
        return { status: "pending", items: [], truncated: false, ...serverBusy(server) };
      if (response.kind !== "full" || !response.items)
        throw new LspProtocolError("Expected full diagnostic report without previousResultId");
      server.diagnostics.set(uri, {
        items: response.items,
        version,
        receivedAt: new Date().toISOString(),
        generation: server.generation,
      });
    } else {
      const ready = () => {
        const entry = server.diagnostics.get(uri);
        return (
          entry && entry.generation === server.generation && (entry.version === undefined || entry.version === version)
        );
      };
      if (!ready())
        await new Promise<void>((accept, reject) => {
          const finish = () => {
            clearTimeout(timer);
            server.waiters.delete(wake);
            signal.removeEventListener("abort", abort);
          };
          const wake = () => {
            if (server.state !== "running") {
              finish();
              reject(new LspServerExitedError(server.lastError));
            } else if (ready() || server.documents.get(uri)?.version !== version) {
              finish();
              accept();
            }
          };
          const abort = () => {
            finish();
            reject(signal.reason);
          };
          const timer = setTimeout(() => {
            finish();
            accept();
          }, timeout);
          server.waiters.add(wake);
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) abort();
          else wake();
        });
    }
    const entry = server.diagnostics.get(uri);
    if (
      !entry ||
      server.documents.get(uri)?.version !== version ||
      (entry.version !== undefined && entry.version !== version)
    )
      return { status: "pending", items: [], truncated: false, ...serverBusy(server) };
    const severities = ["error", "warning", "information", "hint"] as const;
    const items = entry.items
      .map((item) => ({
        line: item.range.start.line + 1,
        column: item.range.start.character + 1,
        endLine: item.range.end.line + 1,
        endColumn: item.range.end.character + 1,
        severity: severities[(item.severity ?? 1) - 1] ?? "error",
        message: (typeof item.message === "string" ? item.message : item.message.value).slice(0, 1000),
        ...(item.source ? { source: item.source } : {}),
        ...(item.code !== undefined ? { code: String(item.code) } : {}),
      }))
      .filter((item) => (this.options.diagnosticSeverities ?? ["error", "warning"]).includes(item.severity));
    return {
      status: entry.version === undefined ? "unknown" : "complete",
      receivedAt: entry.receivedAt,
      items: items.slice(0, maximum),
      truncated: items.length > maximum,
      ...serverBusy(server),
    };
  }
}

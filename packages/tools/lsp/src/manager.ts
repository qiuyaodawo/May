import { watch, type FSWatcher } from "node:fs";
import { extname, join } from "node:path";
import type { FormattingOptions, WorkspaceEdit } from "vscode-languageserver-protocol/node";
import { ResponseError } from "vscode-jsonrpc/node";
import { URI } from "vscode-uri";
import {
  readWorkspaceTextFile,
  resolveExistingWorkspacePath,
  type WorkspacePath,
  type WorkspaceFileFeedback,
} from "@sortedyuan/coding-tools";
import type {
  FileDiagnostics,
  LanguageServerManager,
  LanguageServerManagerOptions,
  LanguageServerStatus,
  LspLocation,
  RenamePlan,
  RenameOutput,
  SymbolPosition,
  SymbolList,
  LspCallDirection,
  LspCallHierarchy,
  LspCodeActionList,
  LspFormattingPreview,
} from "./types.js";
import { LspProtocolError } from "./errors.js";
import { serverDefinition } from "./presets.js";
import { RenameTransactions } from "./rename-transaction.js";
import { createServerState, requireConnection, watchedChanges, type ServerState } from "./server-session.js";
import { hash, message } from "./text.js";
import { completenessWarning } from "./completeness.js";
import { DeferredDiagnostics } from "./deferred-diagnostics.js";
import { ServerLifecycle } from "./server-lifecycle.js";
import { DocumentSync } from "./document-sync.js";
import { DiagnosticsCollector } from "./diagnostics-collector.js";
import { LspRequests } from "./lsp-requests.js";

class Manager implements LanguageServerManager {
  private readonly deferred = new DeferredDiagnostics();
  readonly fileFeedback: WorkspaceFileFeedback;
  private readonly servers = new Map<string, ServerState>();
  private readonly extensions = new Map<string, { server: ServerState; language: string }>();
  private readonly options: LanguageServerManagerOptions;
  private readonly limits: Record<
    | "startTimeoutMs"
    | "requestTimeoutMs"
    | "diagnosticsTimeoutMs"
    | "inlineDiagnosticsMs"
    | "shutdownTimeoutMs"
    | "maxFileBytes"
    | "maxResults"
    | "maxHoverChars"
    | "maxEditDiagnostics"
    | "maxDiagnostics"
    | "maxServers",
    number
  >;
  private readonly renames: RenameTransactions;
  private watcher: FSWatcher | undefined;
  private watcherClosed: Promise<void> | undefined;
  private watchTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly changes = new Set<string>();
  private closed: Promise<void> | undefined;
  private recovery: string | undefined;
  private readonly lifecycle: ServerLifecycle;
  private readonly documents: DocumentSync;
  private readonly collector: DiagnosticsCollector;
  private readonly requests: LspRequests;

  constructor(options: LanguageServerManagerOptions) {
    this.options = options;
    this.limits = {
      startTimeoutMs: 60000,
      requestTimeoutMs: 15000,
      diagnosticsTimeoutMs: 3000,
      inlineDiagnosticsMs: options.diagnosticsTimeoutMs ?? 3000,
      shutdownTimeoutMs: 5000,
      maxFileBytes: 1048576,
      maxResults: 200,
      maxHoverChars: 8000,
      maxEditDiagnostics: 20,
      maxDiagnostics: 200,
      maxServers: 4,
    };
    for (const key of Object.keys(this.limits) as (keyof typeof this.limits)[]) {
      const value = options[key];
      if (value !== undefined) {
        if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${key} must be a positive integer`);
        this.limits[key] = value;
      }
    }
    this.renames = new RenameTransactions(
      join(options.dataDirectory, "lsp-rename", `${hash(options.execution.workspace)}.json`),
      { path: (input) => this.path(input), read: (path, signal) => this.read(path, signal) },
    );
    this.lifecycle = new ServerLifecycle({
      execution: options.execution,
      servers: this.servers,
      limits: this.limits,
      isClosed: () => this.closed !== undefined,
      uri: (path) => this.uri(path),
      synchronize: (server, signal) => this.synchronize(server, signal),
    });
    this.documents = new DocumentSync({
      path: (input) => this.path(input),
      read: (path, signal) => this.read(path, signal),
      select: (path) => this.select(path),
      uri: (path) => this.uri(path),
      ensure: (server) => this.ensure(server),
      deferred: this.deferred,
    });
    for (const input of options.servers) {
      const definition = serverDefinition(input);
      if (this.servers.has(definition.id)) throw new TypeError(`Duplicate server ${definition.id}`);
      const server = createServerState(definition);
      this.servers.set(definition.id, server);
      for (const [language, extensions] of Object.entries(definition.languages)) {
        for (const extension of extensions) {
          const key = extension.toLowerCase();
          if (this.extensions.has(key)) throw new TypeError(`Duplicate language extension ${key}`);
          this.extensions.set(key, { server, language });
        }
      }
    }
    this.collector = new DiagnosticsCollector({
      lifecycle: this.lifecycle,
      documents: this.documents,
      deferred: this.deferred,
      path: (input) => this.path(input),
      uri: (path) => this.uri(path),
      select: (path) => this.extensions.get(extname(path.absolute).toLowerCase())?.server,
      diagnosticSeverities: options.diagnosticSeverities,
      limits: this.limits,
    });
    this.requests = new LspRequests({
      execution: options.execution,
      lifecycle: this.lifecycle,
      documents: this.documents,
      servers: this.servers,
      path: (input) => this.path(input),
      uri: (path) => this.uri(path),
      hostUri: (uri) => this.hostUri(uri),
      read: (path, signal) => this.read(path, signal),
      select: (path) => this.select(path),
      planTextChanges: (server, edit, newName, signal) => this.planTextChanges(server, edit, newName, signal),
      limits: this.limits,
    });
    this.fileFeedback = { record: (path, content) => this.collector.record(path, content) };
  }

  async open(): Promise<void> {
    this.recovery = await this.renames.recover();
    this.watcher = watch(this.options.execution.workspace, { recursive: true }, (_event, name) => {
      if (!name || name.toString().replace(/\\/gu, "/").split("/").includes(".git")) return;
      this.changes.add(name.toString());
      if (this.watchTimer) clearTimeout(this.watchTimer);
      this.watchTimer = setTimeout(() => {
        this.watchTimer = undefined;
        const paths = [...this.changes];
        this.changes.clear();
        for (const server of this.servers.values()) {
          if (server.state === "running")
            this.background(
              server,
              this.enqueue(server, () => this.watched(server, paths)),
            );
        }
      }, 200);
    });
    const watcher = this.watcher;
    this.watcherClosed = new Promise<void>((resolve) => watcher.once("close", resolve));
    this.watcher.on("error", (error) => {
      for (const server of this.servers.values()) server.lastError = message(error);
    });
  }

  status(): readonly LanguageServerStatus[] {
    return [...this.servers.values()].map((server) => ({
      id: server.definition.id,
      languages: server.definition.languages,
      state: server.state,
      ...(server.resolved ?? { command: server.definition.command, args: server.definition.args }),
      ...(server.child?.pid && server.child.exitCode === null && server.child.signalCode === null
        ? { pid: server.child.pid }
        : {}),
      progress: [...server.progress.values()],
      ...(server.lastError ? { lastError: server.lastError } : {}),
      stderr: server.stderr,
      logs: server.logs,
      ...(this.recovery ? { recovery: this.recovery } : {}),
    }));
  }

  private async path(input: string): Promise<WorkspacePath> {
    return resolveExistingWorkspacePath(this.options.execution.workspace, input);
  }
  private read(path: WorkspacePath, signal: AbortSignal): Promise<string> {
    return readWorkspaceTextFile(this.options.execution.workspace, path.relative, this.limits.maxFileBytes, signal);
  }
  private select(path: WorkspacePath) {
    const selected = this.extensions.get(extname(path.absolute).toLowerCase());
    if (!selected) throw new Error(`No configured language server for ${path.relative}`);
    return selected;
  }
  private uri(path: WorkspacePath): string {
    const environmentPath = this.options.execution.toEnvironmentPath(path.absolute);
    return (
      this.options.execution.isolation.mode === "host"
        ? URI.file(environmentPath)
        : URI.from({ scheme: "file", path: environmentPath })
    ).toString();
  }
  private hostUri(uri: string): { host?: string; environmentPath: string } {
    const value = URI.parse(uri);
    if (value.scheme !== "file") throw new LspProtocolError(`Unsupported URI: ${uri}`);
    const environmentPath = this.options.execution.isolation.mode === "host" ? value.fsPath : value.path;
    const host = this.options.execution.toHostPath(environmentPath);
    return { ...(host ? { host } : {}), environmentPath };
  }
  private background(server: ServerState, promise: Promise<unknown>): void {
    promise.catch((error: unknown) => {
      server.lastError = message(error);
    });
  }
  private enqueue<T>(server: ServerState, operation: () => Promise<T>): Promise<T> {
    return server.sync.run(operation);
  }
  private ensure(server: ServerState): Promise<void> {
    return this.lifecycle.ensure(server);
  }

  private request<T>(
    server: ServerState,
    method: string,
    params: unknown,
    signal: AbortSignal,
    timeout?: number,
    retry?: boolean,
  ): Promise<T> {
    return this.lifecycle.request<T>(server, method, params, signal, timeout, retry);
  }

  private synchronize(server: ServerState, signal: AbortSignal, target?: WorkspacePath): Promise<void> {
    return this.documents.synchronize(server, signal, target);
  }

  private position(input: SymbolPosition, signal: AbortSignal) {
    return this.documents.position(input, signal);
  }
  definition(input: SymbolPosition, signal: AbortSignal): Promise<readonly LspLocation[]> {
    return this.requests.definition(input, signal);
  }

  references(input: SymbolPosition, includeDeclaration: boolean, signal: AbortSignal) {
    return this.requests.references(input, includeDeclaration, signal);
  }

  implementation(input: SymbolPosition, signal: AbortSignal) {
    return this.requests.implementation(input, signal);
  }

  codeActions(input: SymbolPosition, preview: boolean, signal: AbortSignal): Promise<LspCodeActionList> {
    return this.requests.codeActions(input, preview, signal);
  }

  callHierarchy(input: SymbolPosition, direction: LspCallDirection, signal: AbortSignal): Promise<LspCallHierarchy> {
    return this.requests.callHierarchy(input, direction, signal);
  }

  formatting(input: string, options: FormattingOptions, signal: AbortSignal): Promise<LspFormattingPreview> {
    return this.requests.formatting(input, options, signal);
  }

  hover(input: SymbolPosition, signal: AbortSignal) {
    return this.requests.hover(input, signal);
  }

  documentSymbols(input: string, signal: AbortSignal): Promise<SymbolList> {
    return this.requests.documentSymbols(input, signal);
  }

  workspaceSymbols(language: string, query: string, signal: AbortSignal): Promise<SymbolList> {
    return this.requests.workspaceSymbols(language, query, signal);
  }

  takeDeferredDiagnostics(input: string, signal: AbortSignal): Promise<FileDiagnostics> {
    return this.collector.takeDeferredDiagnostics(input, signal);
  }

  diagnostics(input: string, signal: AbortSignal): Promise<FileDiagnostics> {
    return this.collector.diagnostics(input, signal);
  }

  private async watched(server: ServerState, inputs: string[]): Promise<void> {
    const changes = await watchedChanges(server, inputs, {
      execution: this.options.execution,
      uri: (path) => this.uri(path),
      hostUri: (uri) => this.hostUri(uri),
    });
    await this.synchronize(server, new AbortController().signal);
    if (changes.length)
      await requireConnection(server).sendNotification("workspace/didChangeWatchedFiles", { changes });
  }

  async planRename(input: SymbolPosition, newName: string, signal: AbortSignal): Promise<RenamePlan> {
    if (!newName) throw new TypeError("newName must not be empty");
    const { server, path, params, identifier } = await this.position(input, signal);
    this.requests.supports(server, "renameProvider", "textDocument/rename");
    if (typeof server.capabilities.renameProvider === "object" && server.capabilities.renameProvider.prepareProvider) {
      try {
        if (
          (await this.request(
            server,
            "textDocument/prepareRename",
            params,
            signal,
            this.limits.requestTimeoutMs,
            false,
          )) === null
        )
          throw new Error("This position cannot be renamed");
      } catch (error) {
        if (error instanceof ResponseError && error.code !== -32801 && error.code !== -32802)
          throw new Error(`This position cannot be renamed: ${error.message}`, { cause: error });
        throw error;
      }
    }
    const edit = await this.request<WorkspaceEdit | null>(
      server,
      "textDocument/rename",
      { ...params, newName },
      signal,
      this.limits.requestTimeoutMs,
      false,
    );
    if (!edit) throw new Error("This position cannot be renamed");
    const occurrences = Object.entries(edit.changes ?? {}).flatMap(([uri, entries]) =>
      entries.flatMap((entry) => this.requests.occurrence(uri, entry.range)),
    );
    for (const change of edit.documentChanges ?? []) {
      if ("textDocument" in change)
        occurrences.push(
          ...change.edits.flatMap((entry) => this.requests.occurrence(change.textDocument.uri, entry.range)),
        );
    }
    const warning = await completenessWarning(
      this.options.execution,
      server.definition.languages[this.select(path).language] ?? [],
      identifier,
      occurrences,
      signal,
    );
    return this.planTextChanges(server, edit, newName, signal, warning);
  }
  private planTextChanges(
    server: ServerState,
    edit: WorkspaceEdit,
    newName: string,
    signal: AbortSignal,
    warning?: string,
  ) {
    return this.renames.plan(edit, {
      newName,
      signal,
      maxFileBytes: this.limits.maxFileBytes,
      documents: server.documents,
      hostUri: (uri) => this.hostUri(uri),
      select: (path) => this.select(path),
      ...(warning === undefined ? {} : { completenessWarning: warning }),
    });
  }
  cacheRename(toolCallId: string, input: SymbolPosition & { readonly newName: string }, plan: RenamePlan): void {
    this.renames.cache(toolCallId, input, plan);
  }
  takeRename(toolCallId: string, input: SymbolPosition & { readonly newName: string }): RenamePlan | undefined {
    return this.renames.take(toolCallId, input);
  }
  async executeRename(plan: RenamePlan, signal: AbortSignal, guard = this.options.guard): Promise<RenameOutput> {
    const result = await this.renames.execute(plan, {
      signal,
      guard,
      record: (path, content) => this.collector.record(path, content),
    });
    return plan.completenessWarning === undefined
      ? result
      : { ...result, completenessWarning: plan.completenessWarning };
  }

  async restart(serverId: string): Promise<void> {
    await this.lifecycle.restart(serverId);
  }
  close(): Promise<void> {
    return (this.closed ??= this.closeResources());
  }
  private async closeResources(): Promise<void> {
    this.deferred.close();
    this.watcher?.close();
    if (this.watchTimer) clearTimeout(this.watchTimer);
    await this.watcherClosed;
    await this.renames.settled();
    await this.lifecycle.close();
    this.renames.clear();
  }
}

/** @experimental */
export async function openLanguageServerManager(options: LanguageServerManagerOptions): Promise<LanguageServerManager> {
  const manager = new Manager(options);
  await manager.open();
  return manager;
}

import { relative } from "node:path";
import { createTextChangePreview, type CodingExecutionEnvironment, type WorkspacePath } from "@sortedyuan/coding-tools";
import { raceWithSignal } from "@sortedyuan/may/core";
import {
  Command,
  type CallHierarchyIncomingCall,
  type CallHierarchyItem,
  type CallHierarchyOutgoingCall,
  type CodeAction,
  type DocumentSymbol,
  type FormattingOptions,
  type Hover,
  type Location,
  type LocationLink,
  type Range,
  type ServerCapabilities,
  type SymbolInformation,
  type TextEdit,
  type WorkspaceEdit,
  type WorkspaceSymbol,
} from "vscode-languageserver-protocol/node";
import { completenessWarning, type Occurrence } from "./completeness.js";
import type { DocumentSync } from "./document-sync.js";
import { LspProtocolError } from "./errors.js";
import type { ServerLifecycle } from "./server-lifecycle.js";
import { serverBusy, type ServerState } from "./server-session.js";
import { hash, message } from "./text.js";
import type {
  LspCallDirection,
  LspCallHierarchy,
  LspCodeActionList,
  LspFormattingPreview,
  LspLocation,
  LspSymbol,
  RenamePlan,
  SymbolList,
  SymbolPosition,
} from "./types.js";

interface LspRequestsOptions {
  readonly execution: CodingExecutionEnvironment;
  readonly lifecycle: ServerLifecycle;
  readonly documents: DocumentSync;
  readonly servers: ReadonlyMap<string, ServerState>;
  readonly path: (path: string) => Promise<WorkspacePath>;
  readonly uri: (path: WorkspacePath) => string;
  readonly hostUri: (uri: string) => { host?: string; environmentPath: string };
  readonly read: (path: WorkspacePath, signal: AbortSignal) => Promise<string>;
  readonly select: (path: WorkspacePath) => { server: ServerState; language: string };
  readonly planTextChanges: (
    server: ServerState,
    edit: WorkspaceEdit,
    newName: string,
    signal: AbortSignal,
  ) => Promise<RenamePlan>;
  readonly limits: { readonly maxResults: number; readonly maxHoverChars: number; readonly maxDiagnostics: number };
}

export class LspRequests {
  constructor(private readonly options: LspRequestsOptions) {}

  private get limits(): LspRequestsOptions["limits"] {
    return this.options.limits;
  }

  private get servers(): LspRequestsOptions["servers"] {
    return this.options.servers;
  }

  private path(input: string): Promise<WorkspacePath> {
    return this.options.path(input);
  }

  private uri(path: WorkspacePath): string {
    return this.options.uri(path);
  }

  private hostUri(uri: string): ReturnType<LspRequestsOptions["hostUri"]> {
    return this.options.hostUri(uri);
  }

  private read(path: WorkspacePath, signal: AbortSignal): Promise<string> {
    return this.options.read(path, signal);
  }

  private select(path: WorkspacePath): ReturnType<LspRequestsOptions["select"]> {
    return this.options.select(path);
  }

  private prepare(path: WorkspacePath, signal: AbortSignal): Promise<ServerState> {
    return this.options.documents.prepare(path, signal);
  }

  private position(input: SymbolPosition, signal: AbortSignal) {
    return this.options.documents.position(input, signal);
  }

  private request<T>(server: ServerState, method: string, params: unknown, signal: AbortSignal): Promise<T> {
    return this.options.lifecycle.request<T>(server, method, params, signal);
  }

  private planTextChanges(
    server: ServerState,
    edit: WorkspaceEdit,
    name: string,
    signal: AbortSignal,
  ): Promise<RenamePlan> {
    return this.options.planTextChanges(server, edit, name, signal);
  }

  private busy(server: ServerState) {
    return serverBusy(server);
  }

  supports(server: ServerState, key: keyof ServerCapabilities, method: string): void {
    if (!server.capabilities[key]) throw new Error(`Server ${server.definition.id} does not support ${method}`);
  }

  private async location(uri: string, range: Range, signal: AbortSignal): Promise<LspLocation> {
    const mapped = this.hostUri(uri);
    if (!mapped.host) return { outsideWorkspace: true, environmentPath: mapped.environmentPath };
    const path = await this.path(mapped.host);
    const content = await this.read(path, signal);
    return {
      path: path.relative,
      line: range.start.line + 1,
      column: range.start.character + 1,
      endLine: range.end.line + 1,
      endColumn: range.end.character + 1,
      preview: (content.split(/\r\n|\r|\n/u)[range.start.line] ?? "").slice(0, 200),
    };
  }
  async definition(input: SymbolPosition, signal: AbortSignal): Promise<readonly LspLocation[]> {
    const { server, params } = await this.position(input, signal);
    this.supports(server, "definitionProvider", "textDocument/definition");
    const response = await this.request<Location | Location[] | LocationLink[] | null>(
      server,
      "textDocument/definition",
      params,
      signal,
    );
    return Promise.all(
      (response ? (Array.isArray(response) ? response : [response]) : [])
        .slice(0, this.limits.maxResults)
        .map((entry) =>
          "targetUri" in entry
            ? this.location(entry.targetUri, entry.targetSelectionRange, signal)
            : this.location(entry.uri, entry.range, signal),
        ),
    );
  }
  async references(input: SymbolPosition, includeDeclaration: boolean, signal: AbortSignal) {
    const { server, path, params, identifier } = await this.position(input, signal);
    this.supports(server, "referencesProvider", "textDocument/references");
    const locations =
      (await this.request<Location[] | null>(
        server,
        "textDocument/references",
        { ...params, context: { includeDeclaration } },
        signal,
      )) ?? [];
    const occurrences = locations.flatMap((entry) => this.occurrence(entry.uri, entry.range));
    if (!includeDeclaration && server.capabilities.definitionProvider) {
      const result = await this.request<Location | (Location | LocationLink)[] | null>(
        server,
        "textDocument/definition",
        params,
        signal,
      ).catch((error: unknown) => {
        signal.throwIfAborted();
        server.lastError = message(error);
        return null;
      });
      for (const entry of result === null ? [] : Array.isArray(result) ? result : [result]) {
        occurrences.push(
          ...("targetUri" in entry
            ? this.occurrence(entry.targetUri, entry.targetSelectionRange)
            : this.occurrence(entry.uri, entry.range)),
        );
      }
    }
    const warning = await completenessWarning(
      this.options.execution,
      server.definition.languages[this.select(path).language] ?? [],
      identifier,
      occurrences,
      signal,
    );
    return {
      locations: await Promise.all(
        locations.slice(0, this.limits.maxResults).map((entry) => this.location(entry.uri, entry.range, signal)),
      ),
      truncated: locations.length > this.limits.maxResults,
      ...(warning === undefined ? {} : { completenessWarning: warning }),
      ...this.busy(server),
    };
  }
  occurrence(uri: string, range: Range): Occurrence[] {
    const { host } = this.hostUri(uri);
    if (host === undefined) return [];
    const workspace = this.options.execution.workspace;
    return [
      {
        path: relative(workspace, host).replaceAll("\\", "/"),
        line: range.start.line + 1,
        column: range.start.character + 1,
      },
    ];
  }
  async implementation(input: SymbolPosition, signal: AbortSignal) {
    const { server, params } = await this.position(input, signal);
    const method = "textDocument/implementation";
    this.supports(server, "implementationProvider", method);
    const response = await this.request<Location | (Location | LocationLink)[] | null>(server, method, params, signal);
    const entries = response === null ? [] : Array.isArray(response) ? response : [response];
    return {
      locations: await Promise.all(
        entries
          .slice(0, this.limits.maxResults)
          .map((entry) =>
            "targetUri" in entry
              ? this.location(entry.targetUri, entry.targetSelectionRange, signal)
              : this.location(entry.uri, entry.range, signal),
          ),
      ),
      truncated: entries.length > this.limits.maxResults,
      ...this.busy(server),
    };
  }
  async codeActions(input: SymbolPosition, preview: boolean, signal: AbortSignal): Promise<LspCodeActionList> {
    const { server, params } = await this.position(input, signal);
    const method = "textDocument/codeAction";
    this.supports(server, "codeActionProvider", method);
    const { position, textDocument } = params;
    const diagnostics = (server.diagnostics.get(textDocument.uri)?.items ?? []).filter(
      ({ range }) => range.start.line <= position.line && position.line <= range.end.line,
    );
    const entries =
      (await this.request<(CodeAction | Command)[] | null>(
        server,
        method,
        {
          textDocument,
          range: { start: position, end: { ...position, character: position.character + (input.symbol?.length ?? 0) } },
          context: { diagnostics: diagnostics.slice(0, this.limits.maxDiagnostics), triggerKind: 1 },
        },
        signal,
      )) ?? [];
    const actions: LspCodeActionList["actions"][number][] = [];
    const maximum = preview ? Math.min(this.limits.maxResults, 20) : this.limits.maxResults;
    for (const entry of entries.slice(0, maximum)) {
      signal.throwIfAborted();
      const base = { title: entry.title.slice(0, 500), hasCommand: entry.command !== undefined };
      if (Command.is(entry)) {
        actions.push(base);
        continue;
      }
      const action: CodeAction = entry;
      const summary = {
        ...base,
        ...(action.kind === undefined ? {} : { kind: action.kind }),
        ...(action.isPreferred === undefined ? {} : { preferred: action.isPreferred }),
        ...(action.disabled === undefined ? {} : { disabled: action.disabled.reason.slice(0, 500) }),
      };
      if (!preview || action.disabled !== undefined) {
        actions.push(summary);
        continue;
      }
      try {
        const capability = server.capabilities.codeActionProvider;
        const edit =
          action.edit ??
          (typeof capability === "object" && capability.resolveProvider
            ? (await this.request<CodeAction>(server, "codeAction/resolve", action, signal)).edit
            : undefined);
        const plan = edit === undefined ? undefined : await this.planTextChanges(server, edit, "", signal);
        actions.push(
          plan === undefined
            ? summary
            : {
                ...summary,
                files: plan.files.map((file) =>
                  createTextChangePreview("edit", file.path.relative, file.original, file.updated),
                ),
              },
        );
      } catch (error) {
        signal.throwIfAborted();
        actions.push({ ...summary, previewError: message(error).slice(0, 500) });
      }
    }
    return { actions, truncated: entries.length > maximum };
  }
  async callHierarchy(
    input: SymbolPosition,
    direction: LspCallDirection,
    signal: AbortSignal,
  ): Promise<LspCallHierarchy> {
    const { server, params } = await this.position(input, signal);
    const method = "textDocument/prepareCallHierarchy";
    this.supports(server, "callHierarchyProvider", method);
    const roots = (await this.request<CallHierarchyItem[] | null>(server, method, params, signal)) ?? [];
    const items: LspCallHierarchy["items"][number][] = [];
    const maxRoots = Math.min(this.limits.maxResults, 10);
    let remaining = this.limits.maxResults;
    let truncated = roots.length > maxRoots;
    for (const item of roots.slice(0, maxRoots)) {
      const calls =
        (await this.request<(CallHierarchyIncomingCall | CallHierarchyOutgoingCall)[] | null>(
          server,
          direction === "incoming" ? "callHierarchy/incomingCalls" : "callHierarchy/outgoingCalls",
          { item },
          signal,
        )) ?? [];
      truncated ||= calls.length > remaining;
      items.push({
        name: item.name,
        location: await this.location(item.uri, item.selectionRange, signal),
        calls: await Promise.all(
          calls.slice(0, remaining).map(async (call) => {
            const endpoint = "from" in call ? call.from : call.to;
            truncated ||= call.fromRanges.length > this.limits.maxResults;
            return {
              name: endpoint.name,
              location: await this.location(endpoint.uri, endpoint.selectionRange, signal),
              fromRanges: call.fromRanges.slice(0, this.limits.maxResults),
            };
          }),
        ),
      });
      remaining -= Math.min(calls.length, remaining);
    }
    return { items, truncated };
  }
  async formatting(input: string, options: FormattingOptions, signal: AbortSignal): Promise<LspFormattingPreview> {
    if (!Number.isSafeInteger(options.tabSize) || options.tabSize < 1 || options.tabSize > 16) {
      throw new RangeError("tabSize must be between 1 and 16");
    }
    const path = await this.path(input);
    const server = await this.prepare(path, signal);
    const uri = this.uri(path);
    const version = server.documents.get(uri)?.sentVersion;
    const method = "textDocument/formatting";
    this.supports(server, "documentFormattingProvider", method);
    const edits =
      (await this.request<TextEdit[] | null>(server, method, { textDocument: { uri }, options }, signal)) ?? [];
    if (edits.length === 0) return { edits };
    if (!version) throw new LspProtocolError(`Formatting document was not synchronized: ${path.relative}`);
    const plan = await this.planTextChanges(
      server,
      { documentChanges: [{ textDocument: { uri, version }, edits }] },
      "",
      signal,
    );
    const file = plan.files[0];
    if (
      file === undefined ||
      hash(await this.read(path, signal)) !== file.originalHash ||
      file.original !== server.documents.get(uri)?.content
    ) {
      throw new LspProtocolError(`Formatting document changed: ${path.relative}`);
    }
    return { edits, preview: createTextChangePreview("edit", path.relative, file.original, file.updated) };
  }
  async hover(input: SymbolPosition, signal: AbortSignal) {
    const { server, params } = await this.position(input, signal);
    this.supports(server, "hoverProvider", "textDocument/hover");
    const response = await this.request<Hover | null>(server, "textDocument/hover", params, signal);
    const contents = response?.contents;
    const render = (part: string | { value: string }) => (typeof part === "string" ? part : part.value);
    const text = !contents ? "" : Array.isArray(contents) ? contents.map(render).join("\n\n") : render(contents);
    return {
      text: text.slice(0, this.limits.maxHoverChars),
      truncated: text.length > this.limits.maxHoverChars,
      ...this.busy(server),
    };
  }
  private async symbols(
    entries: readonly (DocumentSymbol | SymbolInformation | WorkspaceSymbol)[],
    uri: string | undefined,
    server: ServerState,
    signal: AbortSignal,
  ): Promise<SymbolList> {
    const flat: { symbol: DocumentSymbol | SymbolInformation | WorkspaceSymbol; uri: string; range: Range }[] = [];
    const visit = (items: readonly (DocumentSymbol | SymbolInformation | WorkspaceSymbol)[]) => {
      for (const symbol of items) {
        if ("selectionRange" in symbol) {
          if (uri === undefined) throw new LspProtocolError("Workspace symbol has no document URI");
          flat.push({ symbol, uri, range: symbol.selectionRange });
          if (symbol.children) visit(symbol.children);
        } else {
          if (!("range" in symbol.location))
            throw new LspProtocolError("Workspace symbol has no range; resolve is not supported");
          flat.push({ symbol, uri: symbol.location.uri, range: symbol.location.range });
        }
      }
    };
    visit(entries);
    const symbols: LspSymbol[] = await Promise.all(
      flat.slice(0, this.limits.maxResults).map(async (entry) => ({
        name: entry.symbol.name,
        kind: entry.symbol.kind,
        location: await this.location(entry.uri, entry.range, signal),
        ...("containerName" in entry.symbol && entry.symbol.containerName
          ? { containerName: entry.symbol.containerName }
          : {}),
      })),
    );
    return { symbols, truncated: flat.length > this.limits.maxResults, ...this.busy(server) };
  }
  async documentSymbols(input: string, signal: AbortSignal): Promise<SymbolList> {
    const path = await this.path(input);
    const server = await this.prepare(path, signal);
    this.supports(server, "documentSymbolProvider", "textDocument/documentSymbol");
    return this.symbols(
      (await this.request<(DocumentSymbol | SymbolInformation)[] | null>(
        server,
        "textDocument/documentSymbol",
        { textDocument: { uri: this.uri(path) } },
        signal,
      )) ?? [],
      this.uri(path),
      server,
      signal,
    );
  }
  async workspaceSymbols(language: string, query: string, signal: AbortSignal): Promise<SymbolList> {
    const server = this.servers.get(language);
    if (!server) throw new Error(`No configured server ${language}`);
    await raceWithSignal(
      server.sync.run(async () => {
        await this.options.lifecycle.ensure(server);
        await this.options.documents.synchronize(server, signal);
      }),
      signal,
    );
    this.supports(server, "workspaceSymbolProvider", "workspace/symbol");
    return this.symbols(
      (await this.request<(SymbolInformation | WorkspaceSymbol)[] | null>(
        server,
        "workspace/symbol",
        { query },
        signal,
      )) ?? [],
      undefined,
      server,
      signal,
    );
  }
}

import { stat } from "node:fs/promises";
import type { WorkspacePath } from "@sortedyuan/coding-tools";
import { raceWithSignal } from "@sortedyuan/may/core";
import { hasErrorCode } from "@sortedyuan/may/storage";
import { identifierAt } from "./completeness.js";
import type { DeferredDiagnostics } from "./deferred-diagnostics.js";
import { requireConnection, requireDocument, type ServerState } from "./server-session.js";
import { hash, tail } from "./text.js";
import type { SymbolPosition } from "./types.js";

interface DocumentSyncOptions {
  readonly path: (input: string) => Promise<WorkspacePath>;
  readonly read: (path: WorkspacePath, signal: AbortSignal) => Promise<string>;
  readonly select: (path: WorkspacePath) => { server: ServerState; language: string };
  readonly uri: (path: WorkspacePath) => string;
  readonly ensure: (server: ServerState) => Promise<void>;
  readonly deferred: DeferredDiagnostics;
}

export class DocumentSync {
  constructor(private readonly options: DocumentSyncOptions) {}

  async sendDocument(
    server: ServerState,
    path: WorkspacePath,
    content: string,
    version: number,
    save: boolean,
    touch = true,
  ): Promise<void> {
    const uri = this.options.uri(path);
    const document = requireDocument(server, uri);
    const connection = requireConnection(server);
    const languageId = this.options.select(path).language;
    if (document.sentVersion === 0)
      await connection.sendNotification("textDocument/didOpen", {
        textDocument: { uri, languageId, version, text: content },
      });
    else if (document.sentVersion < version)
      await connection.sendNotification("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text: content }],
      });
    if (document.sentVersion !== version) server.logs = tail(server.logs + `Document sync ${uri} version ${version}\n`);
    document.sentVersion = version;
    if (touch) document.used = Date.now();
    const sync = server.capabilities.textDocumentSync;
    if (save && typeof sync === "object" && sync.save)
      await connection.sendNotification("textDocument/didSave", {
        textDocument: { uri },
        ...(typeof sync.save === "object" && sync.save.includeText ? { text: content } : {}),
      });
    const opened = [...server.documents.entries()].filter(([, doc]) => doc.sentVersion > 0);
    if (opened.length > 64) {
      const oldest = opened
        .filter(([key, doc]) => key !== uri && doc.pending === 0)
        .sort((a, b) => a[1].used - b[1].used)[0];
      if (!oldest) throw new Error("Document capacity exhausted by pending writes");
      await connection.sendNotification("textDocument/didClose", { textDocument: { uri: oldest[0] } });
      server.documents.delete(oldest[0]);
      server.diagnostics.delete(oldest[0]);
    }
  }
  async synchronize(server: ServerState, signal: AbortSignal, target?: WorkspacePath): Promise<void> {
    for (const [uri, document] of [...server.documents]) {
      signal.throwIfAborted();
      const exists = await stat(document.path.absolute).then(
        () => true,
        (error: unknown) => {
          if (hasErrorCode(error, "ENOENT")) return false;
          throw error;
        },
      );
      if (!exists) {
        if (document.sentVersion)
          await requireConnection(server).sendNotification("textDocument/didClose", { textDocument: { uri } });
        server.documents.delete(uri);
        server.diagnostics.delete(uri);
        this.options.deferred.invalidate(uri, true);
        continue;
      }
      const content = await this.options.read(document.path, signal);
      const changed = hash(content) !== hash(document.content);
      if (changed) {
        document.content = content;
        document.version++;
        server.diagnostics.delete(uri);
        this.options.deferred.invalidate(uri);
      }
      await this.sendDocument(server, document.path, document.content, document.version, changed, false);
    }
    if (target) {
      const uri = this.options.uri(target);
      if (!server.documents.has(uri)) {
        const content = await this.options.read(target, signal);
        server.documents.set(uri, {
          path: target,
          content,
          version: 1,
          sentVersion: 0,
          used: Date.now(),
          pending: 0,
        });
        await this.sendDocument(server, target, content, 1, false);
      }
      requireDocument(server, uri).used = Date.now();
    }
  }
  async prepare(path: WorkspacePath, signal: AbortSignal): Promise<ServerState> {
    const { server } = this.options.select(path);
    await raceWithSignal(
      server.sync.run(async () => {
        await this.options.ensure(server);
        await this.synchronize(server, signal, path);
      }),
      signal,
    );
    return server;
  }
  async position(input: SymbolPosition, signal: AbortSignal) {
    const path = await this.options.path(input.path);
    const server = await this.prepare(path, signal);
    const uri = this.options.uri(path);
    const document = requireDocument(server, uri);
    const lines = document.content.split(/\r\n|\r|\n/u);
    const line = lines[input.line - 1];
    if (!Number.isSafeInteger(input.line) || input.line < 1 || line === undefined)
      throw new RangeError(`Line ${input.line} does not exist in ${path.relative}`);
    let character: number;
    if ((input.column === undefined) === (input.symbol === undefined))
      throw new TypeError("Provide exactly one of symbol or column");
    if (input.column !== undefined) {
      if (
        input.occurrence !== undefined ||
        !Number.isSafeInteger(input.column) ||
        input.column < 1 ||
        input.column > line.length + 1
      )
        throw new RangeError(`Invalid column; line: ${line}`);
      character = input.column - 1;
    } else {
      if (!input.symbol) throw new TypeError("symbol must not be empty");
      const occurrence = input.occurrence ?? 1;
      if (!Number.isSafeInteger(occurrence) || occurrence < 1)
        throw new TypeError("occurrence must be a positive integer");
      character = -1;
      for (let count = 0; count < occurrence; count++) {
        character = line.indexOf(input.symbol, character + 1);
        if (character < 0)
          throw new RangeError(`Symbol ${input.symbol} occurrence ${occurrence} not found; line: ${line}`);
      }
    }
    return {
      server,
      path,
      identifier: input.symbol ?? identifierAt(line, character),
      params: { textDocument: { uri }, position: { line: input.line - 1, character } },
    };
  }
}

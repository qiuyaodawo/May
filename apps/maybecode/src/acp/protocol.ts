import type { UserMessage } from "@sortedyuan/may/core";
import { hasErrorCode } from "@sortedyuan/may/storage";
import { readFile } from "node:fs/promises";

type RpcId = string | number | null;
type RecordValue = Record<string, unknown>;

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export interface RpcRequest {
  readonly method: string;
  readonly id?: RpcId;
  readonly params: RecordValue;
}

export class RpcPeer {
  private nextId = 0;
  private readonly pending = new Map<string, (value: unknown) => void>();

  receive(line: string): RpcRequest | undefined {
    let id: RpcId = null;
    try {
      let decoded: unknown;
      try {
        decoded = JSON.parse(line);
      } catch {
        throw new RpcError(-32700, "Parse error");
      }
      if (!isRecord(decoded) || decoded.jsonrpc !== "2.0") throw new RpcError(-32600, "Invalid request");
      const candidate = decoded.id;
      if (typeof candidate === "string" || typeof candidate === "number") id = candidate;
      if (typeof decoded.method !== "string") {
        if (typeof id === "string" && this.pending.has(id) && ("result" in decoded || "error" in decoded)) {
          this.pending.get(id)?.(decoded.result);
          return undefined;
        }
        throw new RpcError(-32600, "Invalid request");
      }
      if ("id" in decoded && id === null && candidate !== null) throw new RpcError(-32600, "Invalid request ID");
      const params = decoded.params ?? {};
      if (!isRecord(params)) throw new RpcError(-32602, "Parameters must be an object");
      return { method: decoded.method, params, ...("id" in decoded ? { id } : {}) };
    } catch (error) {
      this.error(id, error);
      return undefined;
    }
  }

  result(id: RpcId | undefined, result: unknown): void {
    if (id !== undefined) this.write({ id, result });
  }

  error(id: RpcId | undefined, error: unknown): void {
    if (id === undefined) return;
    const code = error instanceof RpcError ? error.code : -32603;
    this.write({ id, error: { code, message: error instanceof Error ? error.message : "Internal error" } });
  }

  notify(method: string, params: RecordValue): void {
    this.write({ method, params });
  }

  request(method: string, params: RecordValue, signal: AbortSignal): Promise<unknown> {
    const id = `maybecode-${++this.nextId}`;
    if (signal.aborted) return Promise.resolve(undefined);
    const result = new Promise<unknown>((resolve) => this.pending.set(id, resolve));
    const abort = () => this.pending.get(id)?.(undefined);
    signal.addEventListener("abort", abort, { once: true });
    this.write({ id, method, params });
    const forget = () => {
      this.pending.delete(id);
      signal.removeEventListener("abort", abort);
    };
    return result.finally(forget);
  }

  close(): void {
    for (const complete of this.pending.values()) complete(undefined);
  }

  private write(message: RecordValue): void {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }
}

export function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function stringParam(params: RecordValue, name: string): string {
  const value = params[name];
  if (typeof value !== "string" || !value.trim()) throw new RpcError(-32602, `${name} must be a non-empty string`);
  return value;
}

export function promptParam(params: RecordValue): UserMessage {
  const blocks: unknown = params.prompt;
  if (!Array.isArray(blocks) || blocks.length === 0) throw new RpcError(-32602, "prompt must contain text");
  const content = blocks.map((block: unknown) => {
    if (!isRecord(block) || block.type !== "text" || typeof block.text !== "string") {
      throw new RpcError(-32602, "MaybeCode ACP accepts text prompt blocks");
    }
    return { type: "text" as const, text: block.text };
  });
  if (!content.some((part) => part.text.trim())) throw new RpcError(-32602, "prompt must contain text");
  return { role: "user", content };
}

export async function agentVersion(): Promise<string> {
  const appManifest = new URL("../../package.json", import.meta.url);
  const bundledManifest = new URL("../package.json", import.meta.url);
  let source: string;
  try {
    source = await readFile(appManifest, "utf8");
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) throw error;
    source = await readFile(bundledManifest, "utf8");
  }
  const manifest: unknown = JSON.parse(source);
  if (!isRecord(manifest) || typeof manifest.version !== "string") throw new Error("Missing MaybeCode package version");
  return manifest.version;
}

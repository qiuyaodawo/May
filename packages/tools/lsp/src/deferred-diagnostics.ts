import type { FileDiagnostics } from "./types.js";

type Diagnostic = FileDiagnostics["items"][number];

function fingerprint(item: Diagnostic): string {
  return JSON.stringify([item.severity, item.source, item.code, item.message.replace(/\s+/gu, " ").trim()]);
}

export class DiagnosticsLedger {
  private readonly latest = new Map<string, Map<string, number>>();

  clear(uri?: string): void {
    if (uri === undefined) this.latest.clear();
    else this.latest.delete(uri);
  }

  update(uri: string, result: FileDiagnostics): FileDiagnostics {
    if (result.status !== "complete" && result.status !== "unknown") return result;
    const previous = this.latest.get(uri);
    const next = new Map<string, number>();
    const items = result.items.filter((item) => {
      const key = fingerprint(item);
      const count = (next.get(key) ?? 0) + 1;
      next.set(key, count);
      return count > (previous?.get(key) ?? 0);
    });
    this.latest.delete(uri);
    this.latest.set(uri, next);
    if (this.latest.size > 256) {
      const oldest = this.latest.keys().next().value;
      if (oldest !== undefined) this.latest.delete(oldest);
    }
    return { ...result, items };
  }
}

interface MutationDiagnostics {
  readonly mutationVersion: number;
  readonly controller: AbortController;
  readonly promise: Promise<FileDiagnostics>;
  ready?: FileDiagnostics;
  reported?: boolean;
}

export const pendingDiagnostics: FileDiagnostics = { status: "pending", items: [], truncated: false };

export class DeferredDiagnostics {
  private readonly pending = new Map<string, MutationDiagnostics>();
  private readonly ledger = new DiagnosticsLedger();
  private version = 0;

  invalidate(uri: string, clearLedger = false): void {
    this.pending.get(uri)?.controller.abort();
    this.pending.delete(uri);
    if (clearLedger) this.ledger.clear(uri);
  }

  close(): void {
    for (const task of this.pending.values()) task.controller.abort();
    this.pending.clear();
    this.ledger.clear();
  }

  baseline(uri: string, result: FileDiagnostics): void {
    this.ledger.update(uri, result);
  }

  record(uri: string, collect: (signal: AbortSignal) => Promise<FileDiagnostics>) {
    this.invalidate(uri);
    const controller = new AbortController();
    const mutationVersion = ++this.version;
    const promise = Promise.resolve()
      .then(() => collect(controller.signal))
      .then(
        (result) => {
          const latest = this.pending.get(uri);
          if (latest?.mutationVersion !== mutationVersion) return pendingDiagnostics;
          latest.ready = result;
          return result;
        },
        (error: unknown): FileDiagnostics => {
          const latest = this.pending.get(uri);
          if (latest?.mutationVersion !== mutationVersion) return pendingDiagnostics;
          const ready = {
            status: "unavailable",
            reason: error instanceof Error ? error.message : String(error),
            items: [],
            truncated: false,
          } as const;
          latest.ready = ready;
          return ready;
        },
      );
    this.pending.set(uri, { mutationVersion, controller, promise });
    if (this.pending.size > 256) {
      const oldest = this.pending.keys().next().value;
      if (oldest !== undefined) this.invalidate(oldest);
    }
    return (inlineMs: number, signal: AbortSignal) => this.wait(uri, mutationVersion, inlineMs, signal);
  }

  take(uri: string): FileDiagnostics {
    const task = this.pending.get(uri);
    if (task?.ready === undefined || task.reported === true) return pendingDiagnostics;
    task.reported = true;
    return this.ledger.update(uri, task.ready);
  }

  private async wait(
    uri: string,
    mutationVersion: number,
    inlineMs: number,
    signal: AbortSignal,
  ): Promise<FileDiagnostics> {
    signal.throwIfAborted();
    const task = this.pending.get(uri);
    if (task?.mutationVersion !== mutationVersion) return pendingDiagnostics;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort = () => {};
    try {
      await Promise.race([
        task.promise,
        new Promise<void>((resolve, reject) => {
          timer = setTimeout(resolve, inlineMs);
          abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
        }),
      ]);
      signal.throwIfAborted();
      return this.pending.get(uri)?.mutationVersion === mutationVersion ? this.take(uri) : pendingDiagnostics;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  }
}

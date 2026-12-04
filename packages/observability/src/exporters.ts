import { appendFile, mkdir, readdir, unlink } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { AsyncStateSerializer } from "@sortedyuan/may/core";
import { hasErrorCode } from "@sortedyuan/may/storage";

import type { FinishedTraceSpan, SpanExporter } from "./types.js";

/** @experimental */
export class InMemorySpanExporter implements SpanExporter {
  private readonly spans: FinishedTraceSpan[] = [];
  private dropped = 0;
  constructor(private readonly maxSpans = 2_048) {
    if (!Number.isSafeInteger(maxSpans) || maxSpans < 1) throw new RangeError("maxSpans must be positive");
  }
  get droppedSpans(): number {
    return this.dropped;
  }

  export(spans: readonly FinishedTraceSpan[]): void {
    const omitted = Math.max(0, spans.length - this.maxSpans);
    this.dropped += omitted;
    this.spans.push(...spans.slice(omitted));
    const excess = Math.max(0, this.spans.length - this.maxSpans);
    if (excess > 0) {
      this.spans.splice(0, excess);
      this.dropped += excess;
    }
  }

  getFinishedSpans(): readonly FinishedTraceSpan[] {
    return [...this.spans];
  }

  clear(): void {
    this.spans.length = 0;
  }
}

/** @experimental */
export interface ConsoleSpanExporterOptions {
  readonly write?: (line: string) => void;
}

/**
 * Writes one content-free completed span as JSON per line.
 * @experimental
 */
export class ConsoleSpanExporter implements SpanExporter {
  private readonly write: (line: string) => void;

  constructor(options: ConsoleSpanExporterOptions = {}) {
    this.write = options.write ?? ((line) => console.log(line));
  }

  export(spans: readonly FinishedTraceSpan[]): void {
    for (const span of spans) this.write(JSON.stringify(span));
  }
}

/** @experimental */
export interface JsonlFileSpanExporterOptions {
  /** Base file path. Daily rotation inserts YYYY-MM-DD before its extension. */
  readonly path: string;
  readonly rotation?: "daily";
  /** Number of local calendar days retained, including today. Defaults to 60. */
  readonly retentionDays?: number;
  readonly clock?: () => number;
}

/**
 * Appends one completed span per line without holding an open file handle.
 * @experimental
 */
export class JsonlFileSpanExporter implements SpanExporter {
  readonly path: string;

  private readonly rotation: "daily" | undefined;
  private readonly retentionDays: number;
  private readonly clock: () => number;
  private readonly writes = new AsyncStateSerializer();
  private directoryReady: Promise<void> | undefined;
  private lastCleanupDate: string | undefined;

  constructor(options: JsonlFileSpanExporterOptions) {
    if (typeof options !== "object" || options === null) {
      throw new TypeError("JsonlFileSpanExporter options must be an object");
    }
    if (typeof options.path !== "string" || options.path.trim() === "") {
      throw new TypeError("JsonlFileSpanExporter path must be a non-empty string");
    }
    if (options.rotation !== undefined && options.rotation !== "daily") {
      throw new TypeError('JsonlFileSpanExporter rotation must be "daily"');
    }
    if (
      options.retentionDays !== undefined &&
      (!Number.isSafeInteger(options.retentionDays) || options.retentionDays < 1)
    ) {
      throw new RangeError("retentionDays must be a positive safe integer");
    }
    if (options.retentionDays !== undefined && options.rotation === undefined) {
      throw new TypeError("retentionDays requires daily rotation");
    }
    if (options.clock !== undefined && typeof options.clock !== "function") {
      throw new TypeError("JsonlFileSpanExporter clock must be a function");
    }
    this.path = resolve(options.path);
    this.rotation = options.rotation;
    this.retentionDays = options.retentionDays ?? 60;
    this.clock = options.clock ?? Date.now;
  }

  export(spans: readonly FinishedTraceSpan[]): Promise<void> {
    if (spans.length === 0) return this.writes.idle();
    return this.writes.run(async () => {
      await this.prepareDirectory();
      if (this.rotation === undefined) {
        await appendSpans(this.path, spans);
        return;
      }

      const today = localDate(this.clock());
      const cutoff = retentionCutoff(today, this.retentionDays);
      await this.cleanup(today, cutoff);
      const groups = new Map<string, FinishedTraceSpan[]>();
      for (const span of spans) {
        const date = localDate(span.endTime);
        if (date < cutoff) continue;
        const group = groups.get(date);
        if (group === undefined) groups.set(date, [span]);
        else group.push(span);
      }
      for (const [date, group] of groups) {
        await appendSpans(this.rotatedPath(date), group);
      }
    });
  }

  async shutdown(): Promise<void> {
    await this.writes.idle();
  }

  private async prepareDirectory(): Promise<void> {
    this.directoryReady ??= mkdir(dirname(this.path), { recursive: true })
      .then(() => undefined)
      .catch((error) => {
        this.directoryReady = undefined;
        throw error;
      });
    await this.directoryReady;
  }

  private rotatedPath(date: string): string {
    const extension = extname(this.path);
    const name = basename(this.path);
    const stem = extension === "" ? name : name.slice(0, -extension.length);
    return join(dirname(this.path), `${stem}-${date}${extension}`);
  }

  private async cleanup(today: string, cutoff: string): Promise<void> {
    if (this.lastCleanupDate === today) return;
    const extension = extname(this.path);
    const name = basename(this.path);
    const stem = extension === "" ? name : name.slice(0, -extension.length);
    const pattern = new RegExp(`^${escapeRegExp(stem)}-(\\d{4}-\\d{2}-\\d{2})${escapeRegExp(extension)}$`, "u");
    const entries = await readdir(dirname(this.path), { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const match = pattern.exec(entry.name);
      if (match?.[1] === undefined || match[1] >= cutoff) continue;
      try {
        await unlink(join(dirname(this.path), entry.name));
      } catch (error) {
        if (!hasErrorCode(error, "ENOENT")) throw error;
      }
    }
    this.lastCleanupDate = today;
  }
}

async function appendSpans(path: string, spans: readonly FinishedTraceSpan[]): Promise<void> {
  const payload = `${spans.map((span) => JSON.stringify(span)).join("\n")}\n`;
  await appendFile(path, payload, "utf8");
}

function localDate(timestamp: number): string {
  if (!Number.isFinite(timestamp)) {
    throw new RangeError("span timestamp must be a finite number");
  }
  const date = new Date(timestamp);
  return [
    date.getFullYear().toString().padStart(4, "0"),
    (date.getMonth() + 1).toString().padStart(2, "0"),
    date.getDate().toString().padStart(2, "0"),
  ].join("-");
}

function retentionCutoff(today: string, retentionDays: number): string {
  const [year, month, day] = today.split("-").map(Number);
  if (year === undefined || month === undefined || day === undefined) throw new Error("Missing retention date");
  const cutoff = new Date(year, month - 1, day);
  cutoff.setDate(cutoff.getDate() - (retentionDays - 1));
  return localDate(cutoff.getTime());
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

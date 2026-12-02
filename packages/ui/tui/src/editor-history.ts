import { readFileSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { hasErrorCode } from "@sortedyuan/may/storage";

/** @experimental */
export interface EditorHistoryOptions {
  readonly entries?: readonly string[];
  readonly maximumEntries?: number;
  /** Optional JSONL file path for persisting history across sessions. */
  readonly filePath?: string;
  /** Skip sensitive entries such as `/login`, `--token`, `--api-key`. Defaults to true. */
  readonly skipSensitive?: boolean;
  /** Custom sensitivity predicate merged with built-in checks when `skipSensitive` is enabled. */
  readonly isSensitive?: (value: string) => boolean;
  /** Optional error hook for background persistence failures. */
  readonly onError?: (error: unknown) => void;
}

const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /^\/(?:login|auth|token|apikey|api-key|secret)\b/iu,
  /(?:^|\s)--(?:token|api[-_]?key|password|passwd|secret|auth|bearer)(?:=|\s|$)/iu,
  /\b(?:api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|password|secret)\s*=\s*\S+/iu,
  /\bBearer\s+[A-Za-z0-9._-]{8,}\b/u,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}\b/u,
];

/**
 * Determine whether an input line looks like a credential or secret-bearing command
 * that should not be saved into command history.
 * @experimental
 */
export function isSensitiveHistoryEntry(value: string): boolean {
  const trimmed = normalizeValue(value).trim();
  if (trimmed === "") return false;
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

/**
 * In-process command history with optional JSONL file persistence and sensitive-command filtering.
 * @experimental
 */
export class EditorHistory {
  private readonly maximumEntries: number;
  private readonly filePath: string | undefined;
  private readonly skipSensitive: boolean;
  private readonly customSensitive: ((value: string) => boolean) | undefined;
  private readonly onError: ((error: unknown) => void) | undefined;
  private entries: string[];
  private index: number;
  private draft = "";
  private persistedLines = 0;
  private pendingWrite: Promise<void> = Promise.resolve();

  constructor(options: EditorHistoryOptions = {}) {
    this.maximumEntries = positiveInteger(options.maximumEntries ?? 100, "maximumEntries");
    this.filePath = options.filePath;
    this.skipSensitive = options.skipSensitive ?? true;
    this.customSensitive = options.isSensitive;
    this.onError = options.onError;
    this.entries = [];
    if (this.filePath !== undefined) this.loadSync();
    for (const entry of options.entries ?? []) {
      this.pushNormalized(entry);
    }
    this.index = this.entries.length;
  }

  get values(): readonly string[] {
    return [...this.entries];
  }

  loadSync(): void {
    if (this.filePath === undefined) return;
    let raw: string;
    try {
      raw = readFileSync(this.filePath, "utf8");
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) return;
      throw error;
    }
    this.applyPersistedText(raw);
  }

  async load(): Promise<void> {
    if (this.filePath === undefined) return;
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) return;
      throw error;
    }
    this.applyPersistedText(raw);
  }

  record(value: string): void {
    const normalized = normalizeValue(value);
    if (normalized.trim() !== "" && !this.shouldSkip(normalized) && this.entries.at(-1) !== normalized) {
      this.entries.push(normalized);
      if (this.entries.length > this.maximumEntries) {
        this.entries.splice(0, this.entries.length - this.maximumEntries);
      }
      if (this.filePath !== undefined) {
        this.enqueuePersist(normalized);
      }
    }
    this.reset();
  }

  async save(): Promise<void> {
    if (this.filePath === undefined) return;
    const target = this.filePath;
    const snapshot = [...this.entries];
    await this.enqueueTask(async () => {
      await mkdir(dirname(target), { recursive: true });
      const content = snapshot.map((entry) => JSON.stringify({ entry })).join("\n");
      await writeFile(target, content === "" ? "" : `${content}\n`, "utf8");
      this.persistedLines = snapshot.length;
    });
  }

  flush(): Promise<void> {
    return this.pendingWrite;
  }

  previous(current: string): string | undefined {
    if (this.entries.length === 0 || this.index === 0) return undefined;
    if (this.index === this.entries.length) this.draft = current;
    this.index -= 1;
    return this.entries[this.index];
  }

  next(): string | undefined {
    if (this.index >= this.entries.length) return undefined;
    this.index += 1;
    return this.index === this.entries.length ? this.draft : this.entries[this.index];
  }

  reset(): void {
    this.index = this.entries.length;
    this.draft = "";
  }

  private shouldSkip(value: string): boolean {
    if (!this.skipSensitive) return false;
    return isSensitiveHistoryEntry(value) || this.customSensitive?.(value) === true;
  }

  private pushNormalized(value: string): void {
    const normalized = normalizeValue(value);
    if (normalized.trim() === "" || this.shouldSkip(normalized)) return;
    if (this.entries.at(-1) === normalized) return;
    this.entries.push(normalized);
    if (this.entries.length > this.maximumEntries) {
      this.entries.splice(0, this.entries.length - this.maximumEntries);
    }
  }

  private applyPersistedText(raw: string): void {
    this.entries = [];
    const lines = raw.split(/\r?\n/u);
    let parsedCount = 0;
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      const entry = parseHistoryLine(trimmed);
      if (entry === undefined) continue;
      parsedCount += 1;
      this.pushNormalized(entry);
    }
    this.persistedLines = parsedCount;
    this.index = this.entries.length;
  }

  private enqueuePersist(entry: string): void {
    const target = this.filePath;
    if (target === undefined) return;
    this.persistedLines += 1;
    const shouldCompact = this.persistedLines > this.maximumEntries * 2;
    const snapshot = shouldCompact ? [...this.entries] : undefined;
    const task = this.enqueueTask(async () => {
      await mkdir(dirname(target), { recursive: true });
      if (snapshot !== undefined) {
        const content = snapshot.map((item) => JSON.stringify({ entry: item })).join("\n");
        await writeFile(target, content === "" ? "" : `${content}\n`, "utf8");
        this.persistedLines = snapshot.length;
      } else {
        await appendFile(target, `${JSON.stringify({ entry })}\n`, "utf8");
      }
    });
    task.catch((error: unknown) => {
      this.onError?.(error);
    });
  }

  private enqueueTask(work: () => Promise<void>): Promise<void> {
    const next = this.pendingWrite.then(work, work);
    this.pendingWrite = next.catch((error: unknown) => {
      this.onError?.(error);
    });
    return next;
  }
}

export function normalizeValue(value: string): string {
  return value.replace(/\r\n?/gu, "\n");
}

function parseHistoryLine(line: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    if (typeof parsed === "string") return parsed;
    if (typeof parsed === "object" && parsed !== null && "entry" in parsed) {
      const entry = (parsed as { readonly entry?: unknown }).entry;
      return typeof entry === "string" ? entry : undefined;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return value;
}

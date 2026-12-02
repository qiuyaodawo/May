import { readdir, readFile } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { hasErrorCode } from "@sortedyuan/may/storage";

/** @experimental */
export interface FileMentionRange {
  readonly startLine: number;
  readonly endLine: number;
}

/** @experimental */
export interface ParsedFileMention {
  readonly raw: string;
  readonly path: string;
  readonly range?: FileMentionRange;
}

/** @experimental */
export interface ActiveFileMention {
  readonly start: number;
  readonly end: number;
  readonly query: string;
  readonly rangeSuffix: string;
}

/** @experimental */
export interface FileMentionMatch {
  readonly path: string;
  readonly score: number;
  readonly frecency: number;
}

/** @experimental */
export interface FileMentionIndexOptions {
  readonly workspace: string;
  readonly maxFiles?: number;
  readonly maxDepth?: number;
  readonly ignoredDirectories?: readonly string[];
  readonly now?: () => number;
}

interface FrecencyRecord {
  count: number;
  lastUsedAt: number;
}

interface IgnoreRule {
  readonly negated: boolean;
  readonly directoryOnly: boolean;
  readonly anchored: boolean;
  readonly regex: RegExp;
}

const DEFAULT_IGNORED_DIRECTORIES = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".test-output",
  "dist",
  ".next",
  ".turbo",
  "target",
  "__pycache__",
]);

const FRECENCY_HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Parse a `@path` or `@path#start-end` mention token.
 * @experimental
 */
export function parseFileMentionToken(token: string): ParsedFileMention | undefined {
  const trimmed = token.trim();
  if (!trimmed.startsWith("@") || trimmed.length < 2) return undefined;
  const body = trimmed.slice(1);
  const match = /^([^\s#]+)(?:#(\d+)(?:-(\d+))?)?$/u.exec(body);
  if (match === null) return undefined;
  const filePath = match[1];
  if (filePath === undefined || filePath === "") return undefined;
  const startRaw = match[2];
  if (startRaw === undefined) return { raw: trimmed, path: filePath };
  const startLine = Number.parseInt(startRaw, 10);
  const endLine = match[3] === undefined ? startLine : Number.parseInt(match[3], 10);
  if (!Number.isSafeInteger(startLine) || startLine < 1 || !Number.isSafeInteger(endLine) || endLine < startLine) {
    return { raw: trimmed, path: filePath };
  }
  return { raw: trimmed, path: filePath, range: { startLine, endLine } };
}

/**
 * Extract all `@path` / `@path#start-end` file mentions from a composer string.
 * @experimental
 */
export function extractFileMentions(text: string): readonly ParsedFileMention[] {
  const results: ParsedFileMention[] = [];
  const pattern = /(?:^|[\s([{"'])(@[^\s,;)\]}"']+)/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const token = match[1];
    if (token === undefined) continue;
    const parsed = parseFileMentionToken(token);
    if (parsed !== undefined) results.push(parsed);
  }
  return results;
}

/**
 * Detect an active `@...` file mention token immediately before `cursor` (code unit offset).
 * @experimental
 */
export function extractActiveFileMention(input: string, cursor = input.length): ActiveFileMention | undefined {
  const clamped = Math.max(0, Math.min(input.length, cursor));
  let start = clamped;
  while (start > 0 && !/\s/u.test(input[start - 1] ?? "")) start -= 1;
  const token = input.slice(start, clamped);
  if (!token.startsWith("@")) return undefined;
  const body = token.slice(1);
  if (body.includes("@")) return undefined;
  const hashIndex = body.indexOf("#");
  const query = hashIndex < 0 ? body : body.slice(0, hashIndex);
  const rangeSuffix = hashIndex < 0 ? "" : body.slice(hashIndex);
  return { start, end: clamped, query, rangeSuffix };
}

/**
 * Fuzzy subsequence scorer for workspace relative file paths. Returns `undefined` if not matched.
 * @experimental
 */
export function fuzzyScorePath(query: string, candidatePath: string): number | undefined {
  const needle = query.trim().toLowerCase();
  if (needle === "") return 1 / (1 + candidatePath.length * 0.01);
  const normalized = candidatePath.replace(/\\/gu, "/");
  const haystack = normalized.toLowerCase();
  const base = basename(normalized).toLowerCase();
  const baseStart = normalized.length - base.length;

  let score = 0;
  let position = 0;
  let consecutive = 0;
  for (let index = 0; index < needle.length; index++) {
    const ch = needle[index];
    if (ch === undefined) break;
    const found = haystack.indexOf(ch, position);
    if (found < 0) return undefined;
    const isConsecutive = found === position && index > 0;
    consecutive = isConsecutive ? consecutive + 1 : 0;
    const prev = found > 0 ? normalized[found - 1] : undefined;
    const isBoundary =
      found === 0 ||
      prev === "/" ||
      prev === "-" ||
      prev === "_" ||
      prev === "." ||
      (prev !== undefined &&
        prev === prev.toLowerCase() &&
        prev !== prev.toUpperCase() &&
        normalized[found] === normalized[found]?.toUpperCase());
    score += 10;
    if (isConsecutive) score += 8 + Math.min(consecutive * 2, 10);
    if (isBoundary) score += 12;
    if (found >= baseStart) score += 6;
    if (found === baseStart && index === 0) score += 14;
    position = found + 1;
  }

  if (base === needle) score += 40;
  else if (base.startsWith(needle)) score += 24;
  else if (haystack.startsWith(needle)) score += 16;

  score -= normalized.length * 0.15;
  return score;
}

/**
 * Fast, bounded workspace file index with `.gitignore` filtering, fuzzy subsequence matching,
 * and frecency boosting for `@` file mentions.
 * @experimental
 */
export class FileMentionIndex {
  private readonly workspace: string;
  private readonly maxFiles: number;
  private readonly maxDepth: number;
  private readonly ignoredDirectories: ReadonlySet<string>;
  private readonly now: () => number;
  private readonly frecency = new Map<string, FrecencyRecord>();
  private files: string[] = [];
  private loaded = false;
  private pendingRefresh: Promise<readonly string[]> | undefined;

  constructor(options: FileMentionIndexOptions) {
    this.workspace = options.workspace;
    this.maxFiles = Math.max(1, options.maxFiles ?? 5_000);
    this.maxDepth = Math.max(1, options.maxDepth ?? 12);
    this.ignoredDirectories = new Set([...DEFAULT_IGNORED_DIRECTORIES, ...(options.ignoredDirectories ?? [])]);
    this.now = options.now ?? (() => Date.now());
  }

  get indexedFiles(): readonly string[] {
    return this.files;
  }

  get isLoaded(): boolean {
    return this.loaded;
  }

  /** Seed the index directly (useful for tests or host-provided file catalogs). */
  setFiles(paths: readonly string[]): void {
    this.files = paths.map((entry) => entry.replace(/\\/gu, "/")).slice(0, this.maxFiles);
    this.loaded = true;
  }

  async refresh(): Promise<readonly string[]> {
    if (this.pendingRefresh !== undefined) return this.pendingRefresh;
    const task = this.scanWorkspace().finally(() => {
      if (this.pendingRefresh === task) this.pendingRefresh = undefined;
    });
    this.pendingRefresh = task;
    return task;
  }

  async ensureLoaded(): Promise<readonly string[]> {
    if (this.loaded) return this.files;
    return this.refresh();
  }

  recordSelection(filePath: string, timestamp = this.now()): void {
    const normalized = filePath.replace(/\\/gu, "/").replace(/^@/u, "").split("#")[0] ?? "";
    if (normalized === "") return;
    const existing = this.frecency.get(normalized);
    if (existing === undefined) {
      this.frecency.set(normalized, { count: 1, lastUsedAt: timestamp });
    } else {
      existing.count += 1;
      existing.lastUsedAt = Math.max(existing.lastUsedAt, timestamp);
    }
  }

  recordSelectionsFromText(text: string, timestamp = this.now()): void {
    for (const mention of extractFileMentions(text)) {
      this.recordSelection(mention.path, timestamp);
    }
  }

  frecencyBoost(filePath: string, now = this.now()): number {
    const record = this.frecency.get(filePath);
    if (record === undefined) return 0;
    const age = Math.max(0, now - record.lastUsedAt);
    const decay = Math.pow(0.5, age / FRECENCY_HALF_LIFE_MS);
    return Math.log2(record.count + 1) * 25 * decay;
  }

  search(query: string, limit = 12): readonly FileMentionMatch[] {
    const now = this.now();
    const matches: FileMentionMatch[] = [];
    for (const file of this.files) {
      const baseScore = fuzzyScorePath(query, file);
      if (baseScore === undefined) continue;
      const frecency = this.frecencyBoost(file, now);
      matches.push({ path: file, score: baseScore + frecency, frecency });
    }
    matches.sort((left, right) => right.score - left.score || left.path.localeCompare(right.path));
    return matches.slice(0, Math.max(1, limit));
  }

  async searchWorkspace(query: string, limit = 12): Promise<readonly FileMentionMatch[]> {
    await this.ensureLoaded();
    return this.search(query, limit);
  }

  private async scanWorkspace(): Promise<readonly string[]> {
    const rules = await loadGitIgnoreRules(this.workspace);
    const collected: string[] = [];
    const walk = async (directory: string, depth: number): Promise<void> => {
      if (depth > this.maxDepth || collected.length >= this.maxFiles) return;
      let entries;
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (hasErrorCode(error, "ENOENT") || hasErrorCode(error, "EACCES") || hasErrorCode(error, "ENOTDIR")) {
          return;
        }
        throw error;
      }
      entries.sort((left, right) => left.name.localeCompare(right.name));
      for (const entry of entries) {
        if (collected.length >= this.maxFiles) break;
        const fullPath = join(directory, entry.name);
        const rel = relative(this.workspace, fullPath).replace(/\\/gu, "/");
        if (entry.isDirectory()) {
          if (this.ignoredDirectories.has(entry.name)) continue;
          if (isIgnoredByGitIgnore(rel, true, rules)) continue;
          await walk(fullPath, depth + 1);
        } else if (entry.isFile()) {
          if (isIgnoredByGitIgnore(rel, false, rules)) continue;
          collected.push(rel);
        }
      }
    };
    await walk(this.workspace, 0);
    this.files = collected;
    this.loaded = true;
    return this.files;
  }
}

async function loadGitIgnoreRules(workspace: string): Promise<readonly IgnoreRule[]> {
  let content: string;
  try {
    content = await readFile(join(workspace, ".gitignore"), "utf8");
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return [];
    return [];
  }
  const rules: IgnoreRule[] = [];
  for (const rawLine of content.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const negated = trimmed.startsWith("!");
    let pattern = negated ? trimmed.slice(1) : trimmed;
    if (pattern === "") continue;
    const directoryOnly = pattern.endsWith("/");
    if (directoryOnly) pattern = pattern.slice(0, -1);
    const anchored = pattern.startsWith("/") || pattern.includes("/");
    if (pattern.startsWith("/")) pattern = pattern.slice(1);
    rules.push({ negated, directoryOnly, anchored, regex: globToRegExp(pattern, anchored) });
  }
  return rules;
}

function globToRegExp(pattern: string, anchored: boolean): RegExp {
  let source = "";
  for (let index = 0; index < pattern.length; index++) {
    const ch = pattern[index];
    if (ch === "*") {
      if (pattern[index + 1] === "*") {
        source += ".*";
        index += 1;
      } else {
        source += "[^/]*";
      }
    } else if (ch === "?") {
      source += "[^/]";
    } else if (ch !== undefined && /[.+^${}()|[\]\\]/u.test(ch)) {
      source += `\\${ch}`;
    } else if (ch !== undefined) {
      source += ch;
    }
  }
  return new RegExp(anchored ? `^${source}(?:/.*)?$` : `(?:^|/)${source}(?:/.*)?$`, "u");
}

function isIgnoredByGitIgnore(relativePath: string, isDirectory: boolean, rules: readonly IgnoreRule[]): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.directoryOnly && !isDirectory && !relativePath.includes("/")) continue;
    if (rule.regex.test(relativePath)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import writeFileAtomic from "write-file-atomic";
import { hasErrorCode } from "@sortedyuan/may/storage";
import type {
  DesktopPreferences,
  DesktopWindowBounds,
  DesktopWorkspaceEntry,
  EditableDesktopPreferencesPatch,
} from "../shared/types.js";

interface PersistedDesktopState {
  readonly version: 1;
  readonly workspaces: readonly DesktopWorkspaceEntry[];
  readonly preferences: DesktopPreferences;
  readonly windowBounds?: DesktopWindowBounds;
  readonly uiState?: Readonly<Record<string, string>>;
}

const DEFAULT_PREFERENCES: DesktopPreferences = {
  maxActiveHosts: 4,
  closeToTray: false,
};

const DEFAULT_BOUNDS: DesktopWindowBounds = {
  width: 1360,
  height: 860,
};

export const ALLOWED_UI_STATE_KEYS = new Set<string>([
  "may.ui.theme.v1",
  "may.ui.sidebarWidth.v1",
  "may.ui.detailsWidth.v1",
]);

function normalizePathKey(directoryPath: string): string {
  const resolved = resolve(directoryPath);
  return process.platform === "win32" ? resolved.toLocaleLowerCase() : resolved;
}

function clampMaxHosts(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_PREFERENCES.maxActiveHosts;
  return Math.min(8, Math.max(1, Math.round(value)));
}

function parseUiState(raw: unknown): Record<string, string> {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("配置字段 uiState 必须为对象。");
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!ALLOWED_UI_STATE_KEYS.has(key) || typeof value !== "string" || value.length > 512) {
      throw new Error(`配置字段 uiState 包含无效项（${key}）。`);
    }
    result[key] = value;
  }
  return result;
}

function parseState(raw: unknown): PersistedDesktopState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("配置文件根节点必须为 JSON 对象。");
  }
  const record = raw as Record<string, unknown>;
  if (record.version !== 1) {
    throw new Error(`不支持的桌面配置文件版本：${String(record.version)}。`);
  }
  if (!Array.isArray(record.workspaces)) {
    throw new Error("配置字段 workspaces 必须为数组。");
  }
  const workspaces: DesktopWorkspaceEntry[] = [];
  for (let index = 0; index < record.workspaces.length; index += 1) {
    const item = record.workspaces[index];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`配置字段 workspaces[${index}] 格式无效。`);
    }
    const entry = item as Record<string, unknown>;
    if (
      typeof entry.id !== "string" ||
      !entry.id.trim() ||
      typeof entry.name !== "string" ||
      !entry.name.trim() ||
      typeof entry.path !== "string" ||
      !entry.path.trim() ||
      entry.kind !== "managed" ||
      typeof entry.createdAt !== "number" ||
      !Number.isFinite(entry.createdAt) ||
      typeof entry.lastOpenedAt !== "number" ||
      !Number.isFinite(entry.lastOpenedAt) ||
      (entry.pinned !== undefined && typeof entry.pinned !== "boolean")
    ) {
      throw new Error(`配置字段 workspaces[${index}] 缺少必需字段或字段类型错误。`);
    }
    workspaces.push({
      id: entry.id,
      name: entry.name,
      path: resolve(entry.path),
      kind: "managed",
      ...(entry.pinned === true ? { pinned: true } : {}),
      createdAt: entry.createdAt,
      lastOpenedAt: entry.lastOpenedAt,
    });
  }

  if (!record.preferences || typeof record.preferences !== "object" || Array.isArray(record.preferences)) {
    throw new Error("配置字段 preferences 缺失或不是对象。");
  }
  const rawPrefs = record.preferences as Record<string, unknown>;
  if (rawPrefs.maybecodeBin !== undefined && typeof rawPrefs.maybecodeBin !== "string") {
    throw new Error("配置字段 preferences.maybecodeBin 必须为字符串。");
  }
  if (typeof rawPrefs.closeToTray !== "boolean") {
    throw new Error("配置字段 preferences.closeToTray 缺失或不是布尔值。");
  }
  if (
    typeof rawPrefs.maxActiveHosts !== "number" ||
    !Number.isFinite(rawPrefs.maxActiveHosts) ||
    rawPrefs.maxActiveHosts < 1 ||
    rawPrefs.maxActiveHosts > 8
  ) {
    throw new Error("配置字段 preferences.maxActiveHosts 缺失或超出 1–8 范围。");
  }
  const maybecodeBin =
    typeof rawPrefs.maybecodeBin === "string" && rawPrefs.maybecodeBin.trim()
      ? rawPrefs.maybecodeBin.trim()
      : undefined;
  const preferences: DesktopPreferences = {
    maxActiveHosts: Math.round(rawPrefs.maxActiveHosts),
    closeToTray: rawPrefs.closeToTray,
    ...(maybecodeBin === undefined ? {} : { maybecodeBin }),
  };

  let windowBounds: DesktopWindowBounds | undefined;
  if (record.windowBounds !== undefined) {
    if (!record.windowBounds || typeof record.windowBounds !== "object" || Array.isArray(record.windowBounds)) {
      throw new Error("配置字段 windowBounds 必须为对象。");
    }
    const b = record.windowBounds as Record<string, unknown>;
    if (
      typeof b.width !== "number" ||
      !Number.isFinite(b.width) ||
      b.width < 480 ||
      typeof b.height !== "number" ||
      !Number.isFinite(b.height) ||
      b.height < 420 ||
      (b.x !== undefined && (typeof b.x !== "number" || !Number.isFinite(b.x))) ||
      (b.y !== undefined && (typeof b.y !== "number" || !Number.isFinite(b.y))) ||
      (b.maximized !== undefined && typeof b.maximized !== "boolean")
    ) {
      throw new Error("配置字段 windowBounds 格式无效。");
    }
    windowBounds = {
      width: Math.round(b.width),
      height: Math.round(b.height),
      ...(typeof b.x === "number" ? { x: Math.round(b.x) } : {}),
      ...(typeof b.y === "number" ? { y: Math.round(b.y) } : {}),
      ...(b.maximized === true ? { maximized: true } : {}),
    };
  }

  const uiState = parseUiState(record.uiState);
  return {
    version: 1,
    workspaces,
    preferences,
    ...(windowBounds === undefined ? {} : { windowBounds }),
    ...(Object.keys(uiState).length > 0 ? { uiState } : {}),
  };
}

/**
 * Persists local workspace entries, desktop preferences, UI layout state and window geometry.
 * Fails closed on syntax or structural corruption instead of overwriting existing files.
 * Never stores control tokens or provider credentials.
 */
export class WorkspaceRegistry {
  private readonly filePath: string;
  private state: PersistedDesktopState = { version: 1, workspaces: [], preferences: { ...DEFAULT_PREFERENCES } };
  private saveTail: Promise<void> = Promise.resolve();
  private readOnlyReason: string | undefined;

  private constructor(private readonly dataDir: string) {
    this.filePath = join(dataDir, "workspaces.json");
  }

  static async open(dataDir: string): Promise<WorkspaceRegistry> {
    const registry = new WorkspaceRegistry(dataDir);
    await registry.load();
    return registry;
  }

  private async load(): Promise<void> {
    try {
      const content = await readFile(this.filePath, "utf8");
      this.state = parseState(JSON.parse(content));
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) return;
      const detail = error instanceof Error ? error.message : String(error);
      this.readOnlyReason = `无法读取桌面配置文件 ${this.filePath}：${detail}。为防止覆盖原有数据，已停止写入该文件。`;
      throw new Error(this.readOnlyReason, { cause: error });
    }
  }

  private persist(): Promise<void> {
    if (this.readOnlyReason) {
      return Promise.reject(new Error(this.readOnlyReason));
    }
    const snapshot = JSON.stringify(this.state, null, 2) + "\n";
    this.saveTail = this.saveTail
      .catch(() => undefined)
      .then(async () => {
        await mkdir(this.dataDir, { recursive: true });
        await writeFileAtomic(this.filePath, snapshot, { encoding: "utf8" });
      });
    return this.saveTail;
  }

  listManaged(): readonly DesktopWorkspaceEntry[] {
    return [...this.state.workspaces].sort((left, right) => {
      if (Boolean(left.pinned) !== Boolean(right.pinned)) return left.pinned ? -1 : 1;
      return right.lastOpenedAt - left.lastOpenedAt || left.name.localeCompare(right.name);
    });
  }

  getManaged(workspaceId: string): DesktopWorkspaceEntry | undefined {
    return this.state.workspaces.find((item) => item.id === workspaceId);
  }

  async addManaged(directoryPath: string): Promise<DesktopWorkspaceEntry> {
    const resolved = resolve(directoryPath);
    const info = await stat(resolved);
    if (!info.isDirectory()) throw new Error("工作区路径必须是一个已存在的文件夹。");

    const key = normalizePathKey(resolved);
    const now = Date.now();
    const existing = this.state.workspaces.find((item) => normalizePathKey(item.path) === key);
    if (existing) {
      const updated: DesktopWorkspaceEntry = { ...existing, lastOpenedAt: now };
      this.state = {
        ...this.state,
        workspaces: this.state.workspaces.map((item) => (item.id === existing.id ? updated : item)),
      };
      await this.persist();
      return updated;
    }

    const entry: DesktopWorkspaceEntry = {
      id: `ws-${randomUUID().slice(0, 8)}`,
      name: basename(resolved) || resolved,
      path: resolved,
      kind: "managed",
      createdAt: now,
      lastOpenedAt: now,
    };
    this.state = { ...this.state, workspaces: [entry, ...this.state.workspaces] };
    await this.persist();
    return entry;
  }

  async touchManaged(workspaceId: string): Promise<DesktopWorkspaceEntry | undefined> {
    const existing = this.getManaged(workspaceId);
    if (!existing) return undefined;
    const updated: DesktopWorkspaceEntry = { ...existing, lastOpenedAt: Date.now() };
    this.state = {
      ...this.state,
      workspaces: this.state.workspaces.map((item) => (item.id === workspaceId ? updated : item)),
    };
    await this.persist();
    return updated;
  }

  async togglePin(workspaceId: string): Promise<DesktopWorkspaceEntry | null> {
    const existing = this.getManaged(workspaceId);
    if (!existing) return null;
    const updated: DesktopWorkspaceEntry = existing.pinned
      ? {
          id: existing.id,
          name: existing.name,
          path: existing.path,
          kind: existing.kind,
          createdAt: existing.createdAt,
          lastOpenedAt: existing.lastOpenedAt,
        }
      : { ...existing, pinned: true };
    this.state = {
      ...this.state,
      workspaces: this.state.workspaces.map((item) => (item.id === workspaceId ? updated : item)),
    };
    await this.persist();
    return updated;
  }

  async removeManaged(workspaceId: string): Promise<boolean> {
    const before = this.state.workspaces.length;
    const next = this.state.workspaces.filter((item) => item.id !== workspaceId);
    if (next.length === before) return false;
    this.state = { ...this.state, workspaces: next };
    await this.persist();
    return true;
  }

  getPreferences(): DesktopPreferences {
    return { ...this.state.preferences };
  }

  async updatePreferences(patch: EditableDesktopPreferencesPatch): Promise<DesktopPreferences> {
    const current = this.state.preferences;
    const next: DesktopPreferences = {
      maxActiveHosts: patch.maxActiveHosts !== undefined ? clampMaxHosts(patch.maxActiveHosts) : current.maxActiveHosts,
      closeToTray: patch.closeToTray !== undefined ? Boolean(patch.closeToTray) : current.closeToTray,
      ...(current.maybecodeBin === undefined ? {} : { maybecodeBin: current.maybecodeBin }),
    };
    this.state = { ...this.state, preferences: next };
    await this.persist();
    return { ...next };
  }

  async setMaybeCodeBinary(binaryPath: string | undefined): Promise<DesktopPreferences> {
    const current = this.state.preferences;
    let nextBin: string | undefined;
    if (binaryPath !== undefined && binaryPath.trim()) {
      const resolved = resolve(binaryPath.trim());
      const info = await stat(resolved);
      if (!info.isFile()) throw new Error("MaybeCode 可执行路径必须指向一个已存在的文件。");
      nextBin = resolved;
    }
    const next: DesktopPreferences = {
      maxActiveHosts: current.maxActiveHosts,
      closeToTray: current.closeToTray,
      ...(nextBin === undefined ? {} : { maybecodeBin: nextBin }),
    };
    this.state = { ...this.state, preferences: next };
    await this.persist();
    return { ...next };
  }

  getUiState(): Readonly<Record<string, string>> {
    return { ...(this.state.uiState ?? {}) };
  }

  async setUiState(key: string, value: string): Promise<void> {
    if (!ALLOWED_UI_STATE_KEYS.has(key)) {
      throw new Error("不允许写入未登记的界面状态键。");
    }
    if (value.length > 512) {
      throw new Error("界面状态值超出长度限制。");
    }
    const nextUiState: Record<string, string> = { ...(this.state.uiState ?? {}), [key]: value };
    this.state = { ...this.state, uiState: nextUiState };
    await this.persist();
  }

  getWindowBounds(): DesktopWindowBounds {
    return this.state.windowBounds ? { ...this.state.windowBounds } : { ...DEFAULT_BOUNDS };
  }

  async saveWindowBounds(bounds: DesktopWindowBounds): Promise<void> {
    this.state = { ...this.state, windowBounds: { ...bounds } };
    await this.persist();
  }
}

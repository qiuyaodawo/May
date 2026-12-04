import {
  UiError,
  type UiCommand,
  type UiImageAttachmentInput,
  type UiReceipt,
  type UiSnapshot,
  type UiPage,
  type UiResource,
  type UiBlock,
  type UiField,
  type UiFieldPage,
  type UiCommandOutput,
  type UiCompletion,
  type UiWorkspaceDiff,
} from "./protocol.js";

/** @experimental */
export interface UiCommandOptions {
  readonly attachments?: readonly UiImageAttachmentInput[];
  readonly feedback?: string;
}

/** @experimental */
export interface UiClientState {
  readonly snapshot: UiSnapshot | null;
  readonly connection: "disconnected" | "connecting" | "connected" | "reconnecting";
  readonly busy: boolean;
  readonly selecting: boolean;
  readonly error: string | null;
  readonly output?: UiCommandOutput | null;
  readonly diff?: UiWorkspaceDiff | null;
}

/**
 * Browser-safe client. Credentials are memory-only; commands are never auto-retried.
 * @experimental
 */
export class UiClient {
  private token = "";
  private selectedId: string | undefined;
  private lifetime: AbortController | undefined;
  private generation = 0;
  private refreshId = 0;
  private selectionVersion = 0;
  private readonly watches = new Set<Promise<void>>();
  private listeners = new Set<(state: UiClientState) => void>();
  private value: UiClientState = {
    snapshot: null,
    connection: "disconnected",
    busy: false,
    selecting: false,
    error: null,
  };
  constructor(
    private readonly baseUrl = "",
    private readonly request: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}
  get state(): UiClientState {
    return this.value;
  }
  subscribe(listener: (state: UiClientState) => void): () => void {
    this.listeners.add(listener);
    listener(this.value);
    return () => this.listeners.delete(listener);
  }
  private update(change: Partial<UiClientState>): void {
    this.value = { ...this.value, ...change };
    for (const listener of this.listeners) listener(this.value);
  }
  async connect(token: string): Promise<void> {
    const disconnected = this.disconnect();
    const generation = this.generation;
    await disconnected;
    if (generation !== this.generation) return;
    this.token = token;
    const lifetime = new AbortController();
    this.lifetime = lifetime;
    this.update({ connection: "connecting", error: null });
    try {
      await this.refresh();
    } catch (error) {
      if (generation === this.generation) {
        await this.disconnect();
        this.update({ error: describe(error) });
      }
      throw error;
    }
    if (generation === this.generation) {
      const watch = this.watch(lifetime.signal, generation).then(
        () => {
          this.watches.delete(watch);
        },
        (error: unknown) => {
          this.watches.delete(watch);
          if (generation === this.generation) this.update({ error: describe(error) });
        },
      );
      this.watches.add(watch);
    }
  }
  async disconnect(): Promise<void> {
    this.reset(null);
    await Promise.all([...this.watches]);
  }
  private reset(error: string | null): void {
    this.generation++;
    this.lifetime?.abort();
    this.lifetime = undefined;
    this.token = "";
    this.selectedId = undefined;
    this.selectionVersion++;
    this.update({
      snapshot: null,
      connection: "disconnected",
      busy: false,
      selecting: false,
      error,
      output: null,
      diff: null,
    });
  }
  async select(id?: string): Promise<void> {
    if (!this.lifetime) throw new UiError(409, "请先连接本地服务。");
    if (this.value.snapshot?.activeId !== undefined) {
      if (id === undefined || id === this.value.snapshot.activeId) {
        await this.refresh();
        return;
      }
      await this.command("session.activate", {}, id);
      return;
    }
    const version = ++this.selectionVersion,
      previous = this.value.snapshot?.selectedId ?? undefined;
    this.selectedId = id;
    this.update({ selecting: true, error: null, output: null, diff: null });
    try {
      await this.refresh();
    } catch (error) {
      if (version === this.selectionVersion) {
        this.selectedId = previous;
        this.update({ error: describe(error) });
      }
      throw error;
    } finally {
      if (version === this.selectionVersion) this.update({ selecting: false });
    }
  }
  async refresh(): Promise<void> {
    const generation = this.generation,
      selected = this.selectedId,
      refreshId = ++this.refreshId;
    const snapshot = (await this.json(
      `/api/ui/snapshot${selected === undefined ? "" : `?selected=${encodeURIComponent(selected)}`}`,
    )) as UiSnapshot;
    if (generation !== this.generation || selected !== this.selectedId || refreshId !== this.refreshId) return;
    if (snapshot.version !== 1 || typeof snapshot.hostId !== "string") throw new UiError(409, "不兼容的 UI 协议版本。");
    const previous = this.value.snapshot;
    if (previous?.hostId === snapshot.hostId && snapshot.revision < previous.revision) return;
    const changedSelection = previous?.hostId !== snapshot.hostId || previous?.selectedId !== snapshot.selectedId;
    if (snapshot.activeId !== undefined) this.selectedId = snapshot.selectedId ?? undefined;
    if (changedSelection && snapshot.activeId !== undefined) this.selectionVersion++;
    this.update({ snapshot, connection: "connected", ...(changedSelection ? { output: null, diff: null } : {}) });
  }
  readResources(query = "", cursor?: string): Promise<UiPage<UiResource>> {
    return this.read("resources", { query, ...(cursor ? { cursor } : {}) }, false);
  }
  async readMedia(id: string, signal?: AbortSignal): Promise<Blob> {
    const snapshot = this.value.snapshot,
      generation = this.generation;
    if (!snapshot?.selectedId || !this.lifetime) throw new UiError(409, "请先选择会话。");
    const params = new URLSearchParams({ id, selected: snapshot.selectedId, hostId: snapshot.hostId });
    const response = await this.request(`${this.baseUrl}/api/ui/media?${params}`, {
      headers: { authorization: `Bearer ${this.token}` },
      credentials: "omit",
      cache: "no-store",
      signal: signal ? AbortSignal.any([this.lifetime.signal, signal]) : this.lifetime.signal,
    });
    if (!response.ok) throw new UiError(response.status, "图片读取失败。");
    const blob = await response.blob();
    if (generation !== this.generation || snapshot.selectedId !== this.value.snapshot?.selectedId)
      throw new UiError(409, "浏览对象已改变。");
    return blob;
  }
  complete(text: string): Promise<{ hostId: string; items: readonly UiCompletion[] }> {
    return this.read("complete", { text });
  }
  async interact(name: string, args: Record<string, string> = {}): Promise<void> {
    const snapshot = this.value.snapshot,
      generation = this.generation;
    if (
      !snapshot ||
      this.value.connection !== "connected" ||
      this.value.selecting ||
      !snapshot.commands.includes(name) ||
      ![snapshot.controls?.responseCommand, snapshot.controls?.cancelCommand].includes(name)
    )
      throw new UiError(409, "当前交互已不可用。");
    const command: UiCommand = {
      version: 1,
      hostId: snapshot.hostId,
      requestId: crypto.randomUUID(),
      name,
      targetId: snapshot.activeId ?? snapshot.selectedId,
      args,
    };
    await this.json("/api/ui/commands", command);
    if (generation === this.generation) await this.refresh();
  }
  readHistory(query = "", cursor?: string): Promise<UiPage<UiBlock>> {
    return this.read("history", { query, ...(cursor ? { cursor } : {}) });
  }
  readField(blockId: string, field: UiField, offset = 0, version?: string): Promise<UiFieldPage> {
    return this.read("field", { block: blockId, field, offset: String(offset), ...(version ? { version } : {}) });
  }
  private async read<T extends { hostId: string }>(
    kind: string,
    args: Record<string, string>,
    scoped = true,
  ): Promise<T> {
    const snapshot = this.value.snapshot,
      generation = this.generation,
      selection = this.selectionVersion;
    const selected = scoped ? snapshot?.selectedId : undefined;
    if (!snapshot || this.value.connection !== "connected" || (scoped && (this.value.selecting || !selected)))
      throw new UiError(409, "请先连接并选择资源。");
    const params = new URLSearchParams({
      ...args,
      hostId: snapshot.hostId,
      ...(selected ? { selected } : {}),
    });
    const result = (await this.json(`/api/ui/${kind}?${params}`)) as T;
    if (
      generation !== this.generation ||
      result.hostId !== this.value.snapshot?.hostId ||
      (scoped && (selection !== this.selectionVersion || snapshot.selectedId !== this.value.snapshot?.selectedId))
    )
      throw new UiError(409, "浏览对象已改变，已忽略旧读取结果。");
    return result;
  }
  async command(
    name: string,
    args: Record<string, string> = {},
    targetId = this.value.snapshot?.selectedId ?? null,
    options?: UiCommandOptions,
  ): Promise<void> {
    const snapshot = this.value.snapshot;
    if (
      !snapshot ||
      this.value.busy ||
      this.value.selecting ||
      (this.selectedId !== undefined && this.selectedId !== snapshot.selectedId) ||
      this.value.connection !== "connected"
    )
      throw new UiError(409, "当前未连接、正在浏览切换或已有操作正在提交。");
    const generation = this.generation,
      selectionVersion = this.selectionVersion;
    const trimmedFeedback = options?.feedback?.trim();
    const command: UiCommand = {
      version: 1,
      hostId: snapshot.hostId,
      requestId: crypto.randomUUID(),
      name,
      targetId,
      ...(snapshot.activeId === undefined ? {} : { expectedActiveId: snapshot.activeId }),
      args,
      ...(options?.attachments?.length ? { attachments: options.attachments } : {}),
      ...(trimmedFeedback ? { feedback: trimmedFeedback } : {}),
    };
    this.update({ busy: true, error: null });
    try {
      const receipt = (await this.json("/api/ui/commands", command)) as UiReceipt;
      if (generation !== this.generation) return;
      if (receipt.disconnect) {
        await this.disconnect();
        return;
      }
      if (selectionVersion === this.selectionVersion)
        this.update({ output: receipt.output ?? null, diff: receipt.diff ?? null });
      if (selectionVersion === this.selectionVersion && receipt.selectedId !== undefined)
        this.selectedId = receipt.selectedId ?? undefined;
      await this.refresh();
    } catch (error) {
      if (generation === this.generation)
        this.update({ error: `${describe(error)} 请先检查当前状态；未自动重发命令。` });
      throw error;
    } finally {
      if (generation === this.generation) this.update({ busy: false });
    }
  }
  private async json(path: string, body?: UiCommand): Promise<unknown> {
    const response = await this.request(this.baseUrl + path, {
      method: body ? "POST" : "GET",
      cache: "no-store",
      credentials: "omit",
      headers: { authorization: `Bearer ${this.token}`, ...(body ? { "content-type": "application/json" } : {}) },
      signal: this.lifetime?.signal ?? null,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = (await response.json()) as { error?: string };
    if (!response.ok) throw new UiError(response.status, data.error ?? `HTTP ${response.status}`);
    return data;
  }
  private async watch(signal: AbortSignal, generation: number): Promise<void> {
    let backoff = 500;
    while (!signal.aborted) {
      try {
        const response = await this.request(this.baseUrl + "/api/ui/events", {
          headers: { authorization: `Bearer ${this.token}` },
          credentials: "omit",
          cache: "no-store",
          signal,
        });
        if (!response.ok || !response.body) throw new UiError(response.status, "实时连接不可用。");
        // The stream carries invalidations, never authoritative state. Every reconnect fetches a full snapshot.
        await this.refresh();
        backoff = 500;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        try {
          while (!signal.aborted) {
            const part = await reader.read();
            if (part.done) break;
            buffer += decoder.decode(part.value, { stream: true });
            const parsed = consumeSseFrames(buffer);
            buffer = parsed.rest;
            let needsRefresh = shouldRefreshFromFrames(parsed.frames, this.value.snapshot?.revision);
            if (buffer.length > MAX_SSE_BUFFER_BYTES) {
              buffer = "";
              needsRefresh = true;
            }
            if (needsRefresh) {
              await this.refresh();
            }
          }
        } finally {
          await reader.cancel().catch(() => {
            /* Stream may already be closed. */
          });
          reader.releaseLock();
        }
      } catch (error) {
        if (signal.aborted || generation !== this.generation) return;
        if (error instanceof UiError && error.status === 401) {
          this.reset("连接凭据已失效，请重新连接。");
          return;
        }
      }
      if (signal.aborted || generation !== this.generation) return;
      this.update({ connection: "reconnecting" });
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const timer = setTimeout(finish, backoff);
        signal.addEventListener("abort", finish, { once: true });
      });
      backoff = Math.min(backoff * 2, 10_000);
    }
  }
}
function describe(error: unknown): string {
  return error instanceof Error ? error.message : "连接失败。";
}

const MAX_SSE_BUFFER_BYTES = 64 * 1024;

function consumeSseFrames(buffer: string): { readonly frames: readonly string[]; readonly rest: string } {
  const normalized = buffer.replace(/\r\n/gu, "\n");
  const parts = normalized.split("\n\n");
  const rest = parts.pop() ?? "";
  return { frames: parts, rest };
}

function shouldRefreshFromFrames(frames: readonly string[], currentRevision: number | undefined): boolean {
  let refresh = false;
  for (const frame of frames) {
    const dataLines: string[] = [];
    let hasEvent = false;
    for (const rawLine of frame.split("\n")) {
      if (!rawLine || rawLine.startsWith(":")) continue;
      if (rawLine.startsWith("event:")) {
        hasEvent = true;
      } else if (rawLine.startsWith("data:")) {
        hasEvent = true;
        dataLines.push(rawLine.slice(5).trimStart());
      }
    }
    if (!hasEvent) continue;
    if (currentRevision === undefined || dataLines.length === 0) {
      refresh = true;
      continue;
    }
    try {
      const payload: unknown = JSON.parse(dataLines.join("\n"));
      if (payload && typeof payload === "object" && !Array.isArray(payload)) {
        const revision = (payload as Record<string, unknown>).revision;
        if (typeof revision === "number") {
          if (revision > currentRevision) refresh = true;
        } else {
          refresh = true;
        }
      } else {
        refresh = true;
      }
    } catch {
      refresh = true;
    }
  }
  return refresh;
}

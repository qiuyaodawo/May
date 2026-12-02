import type { UiSnapshot } from "@sortedyuan/ui-client";
import type { DesktopNotificationPayload, DesktopWorkspaceEntry } from "../shared/types.js";
import type { ManagedHostTarget } from "./host-supervisor.js";

export interface WorkspaceLiveMeta {
  readonly activeRun: boolean;
  readonly pendingApprovals: number;
  readonly disconnected?: boolean;
  readonly error?: string;
}

export interface RuntimeMonitorOptions {
  readonly onMetaChange: () => void;
  readonly onNotify: (payload: DesktopNotificationPayload) => void;
  readonly shouldNotify?: (workspaceId: string) => boolean;
}

interface WatchEntry {
  readonly workspaceId: string;
  readonly hostId: string;
  readonly controller: AbortController;
  done: Promise<void>;
  name: string;
}

interface InternalMeta extends WorkspaceLiveMeta {
  readonly interactionIds: ReadonlySet<string>;
}

const MAX_SSE_BUFFER_BYTES = 64 * 1024;

function hasActionableSseFrame(frames: readonly string[]): boolean {
  for (const frame of frames) {
    if (!frame.trim()) continue;
    for (const line of frame.split(/\r?\n/u)) {
      if (!line || line.startsWith(":")) continue;
      if (line.startsWith("data:") || line.startsWith("event:")) return true;
    }
  }
  return false;
}

/**
 * Maintains one lightweight authenticated SSE + status/snapshot watcher per running/attached host in the main process
 * so background workspaces continue updating rail badges and firing approval/completion notifications.
 */
export class RuntimeMonitor {
  private readonly watchers = new Map<string, WatchEntry>();
  private readonly meta = new Map<string, InternalMeta>();

  constructor(private readonly options: RuntimeMonitorOptions) {}

  getMeta(workspaceId: string): WorkspaceLiveMeta | undefined {
    const item = this.meta.get(workspaceId);
    if (!item) return undefined;
    return {
      activeRun: item.activeRun,
      pendingApprovals: item.pendingApprovals,
      ...(item.disconnected ? { disconnected: true } : {}),
      ...(item.error !== undefined ? { error: item.error } : {}),
    };
  }

  sync(
    workspaces: readonly DesktopWorkspaceEntry[],
    resolveTarget: (workspaceId: string) => ManagedHostTarget | undefined,
  ): void {
    const activeIds = new Set<string>();
    for (const workspace of workspaces) {
      const target = resolveTarget(workspace.id);
      if (!target) continue;
      activeIds.add(workspace.id);
      const existing = this.watchers.get(workspace.id);
      if (existing && existing.hostId === target.hostId) {
        existing.name = workspace.name;
        continue;
      }
      if (existing) {
        existing.controller.abort();
        this.watchers.delete(workspace.id);
      }
      const controller = new AbortController();
      const entry: WatchEntry = {
        workspaceId: workspace.id,
        hostId: target.hostId,
        controller,
        name: workspace.name,
        done: Promise.resolve(),
      };
      entry.done = this.watchTarget(entry, target, controller.signal);
      this.watchers.set(workspace.id, entry);
    }

    for (const [workspaceId, entry] of this.watchers) {
      if (!activeIds.has(workspaceId)) {
        entry.controller.abort();
        this.watchers.delete(workspaceId);
        if (this.meta.delete(workspaceId)) {
          this.options.onMetaChange();
        }
      }
    }
  }

  async stopAll(): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const entry of this.watchers.values()) {
      entry.controller.abort();
      pending.push(entry.done);
    }
    this.watchers.clear();
    this.meta.clear();
    await Promise.allSettled(pending);
  }

  private markDisconnected(entry: WatchEntry, error: string): void {
    const previous = this.meta.get(entry.workspaceId);
    const next: InternalMeta = {
      activeRun: false,
      pendingApprovals: 0,
      disconnected: true,
      error,
      interactionIds: new Set<string>(),
    };
    const changed =
      !previous ||
      previous.activeRun !== false ||
      previous.pendingApprovals !== 0 ||
      previous.disconnected !== true ||
      previous.error !== error;
    this.meta.set(entry.workspaceId, next);
    if (changed) this.options.onMetaChange();
  }

  private applyLiveState(entry: WatchEntry, activeRun: boolean, interactionIds: ReadonlySet<string>): void {
    const next: InternalMeta = {
      activeRun,
      pendingApprovals: interactionIds.size,
      interactionIds,
    };
    const previous = this.meta.get(entry.workspaceId);
    const changed =
      !previous ||
      previous.activeRun !== next.activeRun ||
      previous.pendingApprovals !== next.pendingApprovals ||
      Boolean(previous.disconnected);
    this.meta.set(entry.workspaceId, next);
    if (changed) this.options.onMetaChange();

    if (previous && !previous.disconnected && (this.options.shouldNotify?.(entry.workspaceId) ?? true)) {
      let newlyAddedApprovals = 0;
      for (const id of next.interactionIds) {
        if (!previous.interactionIds.has(id)) newlyAddedApprovals += 1;
      }
      if (newlyAddedApprovals > 0) {
        this.options.onNotify({
          workspaceId: entry.workspaceId,
          title: `${entry.name} · 需要确认`,
          body: `有 ${next.pendingApprovals} 项操作等待你的确认。`,
        });
      } else if (previous.activeRun && !next.activeRun) {
        this.options.onNotify({
          workspaceId: entry.workspaceId,
          title: `${entry.name} · 任务已完成`,
          body: "当前运行已结束，点击返回查看结果。",
        });
      }
    }
  }

  private async refreshStatus(
    entry: WatchEntry,
    target: ManagedHostTarget,
    signal: AbortSignal,
  ): Promise<"ok" | "fallback" | "unauthorized"> {
    const response = await fetch(`${target.url}/api/ui/status`, {
      headers: { authorization: `Bearer ${target.token}` },
      redirect: "error",
      signal,
    });
    if (response.status === 401) return "unauthorized";
    if (response.status === 404) return "fallback";
    if (!response.ok || signal.aborted) return "ok";
    const raw: unknown = await response.json();
    if (signal.aborted || !raw || typeof raw !== "object" || Array.isArray(raw)) return "ok";
    const status = raw as Record<string, unknown>;
    if (
      status.version !== 1 ||
      status.hostId !== target.hostId ||
      typeof status.activeRun !== "boolean" ||
      !Array.isArray(status.interactionIds) ||
      !status.interactionIds.every((item): item is string => typeof item === "string")
    ) {
      return "ok";
    }
    this.applyLiveState(entry, status.activeRun, new Set(status.interactionIds));
    return "ok";
  }

  private async refreshSnapshot(
    entry: WatchEntry,
    target: ManagedHostTarget,
    signal: AbortSignal,
  ): Promise<"ok" | "unauthorized"> {
    const response = await fetch(`${target.url}/api/ui/snapshot`, {
      headers: { authorization: `Bearer ${target.token}` },
      redirect: "error",
      signal,
    });
    if (response.status === 401) return "unauthorized";
    if (!response.ok || signal.aborted) return "ok";
    const raw: unknown = await response.json();
    if (signal.aborted || !raw || typeof raw !== "object" || Array.isArray(raw)) return "ok";
    const snapshot = raw as Partial<UiSnapshot>;
    if (
      snapshot.version !== 1 ||
      snapshot.hostId !== target.hostId ||
      !Array.isArray(snapshot.interactions) ||
      !Array.isArray(snapshot.commands) ||
      !snapshot.commands.every((item): item is string => typeof item === "string") ||
      !snapshot.interactions.every(
        (item): item is UiSnapshot["interactions"][number] =>
          Boolean(item) &&
          typeof item === "object" &&
          !Array.isArray(item) &&
          typeof (item as Record<string, unknown>).id === "string",
      )
    ) {
      return "ok";
    }

    const interactionIds = new Set(snapshot.interactions.map((item) => item.id));
    const activeRun = Boolean(snapshot.controls?.busy || snapshot.commands.includes("run.cancel"));
    this.applyLiveState(entry, activeRun, interactionIds);
    return "ok";
  }

  private async refreshState(
    entry: WatchEntry,
    target: ManagedHostTarget,
    useStatus: boolean,
    signal: AbortSignal,
  ): Promise<"ok" | "unauthorized"> {
    if (useStatus) {
      const outcome = await this.refreshStatus(entry, target, signal);
      if (outcome !== "fallback") return outcome;
    }
    return this.refreshSnapshot(entry, target, signal);
  }

  private async watchTarget(entry: WatchEntry, target: ManagedHostTarget, signal: AbortSignal): Promise<void> {
    let backoffMs = 500;
    while (!signal.aborted) {
      try {
        const response = await fetch(`${target.url}/api/ui/events`, {
          headers: {
            authorization: `Bearer ${target.token}`,
            "x-may-ui-mode": "status",
          },
          redirect: "error",
          signal,
        });
        if (!response.ok || !response.body) {
          if (response.status === 401) {
            this.markDisconnected(entry, "宿主认证已失效，请重新附着或重启工作区。");
            return;
          }
          throw new Error(`SSE status ${response.status}`);
        }
        const useStatus = response.headers.get("x-may-ui-status") === "1";
        backoffMs = 500;
        const initial = await this.refreshState(entry, target, useStatus, signal);
        if (initial === "unauthorized") {
          this.markDisconnected(entry, "宿主认证已失效，请重新附着或重启工作区。");
          return;
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        try {
          while (!signal.aborted) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true });
            const frames = buffer.split(/\r?\n\r?\n/u);
            buffer = frames.pop() ?? "";
            let needsRefresh = hasActionableSseFrame(frames);
            if (buffer.length > MAX_SSE_BUFFER_BYTES) {
              buffer = "";
              needsRefresh = true;
            }
            if (needsRefresh) {
              const outcome = await this.refreshState(entry, target, useStatus, signal);
              if (outcome === "unauthorized") {
                this.markDisconnected(entry, "宿主认证已失效，请重新附着或重启工作区。");
                return;
              }
            }
          }
        } finally {
          await reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
        if (!signal.aborted) {
          this.markDisconnected(entry, "与工作区宿主的连接已断开，正在尝试重连…");
        }
      } catch {
        if (signal.aborted) return;
        this.markDisconnected(entry, "无法连接到工作区宿主，正在尝试重连…");
      }
      if (signal.aborted) return;
      await new Promise<void>((resolveWait) => {
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", done);
          resolveWait();
        };
        const timer = setTimeout(done, backoffMs);
        signal.addEventListener("abort", done, { once: true });
      });
      backoffMs = Math.min(backoffMs * 2, 10_000);
    }
  }
}

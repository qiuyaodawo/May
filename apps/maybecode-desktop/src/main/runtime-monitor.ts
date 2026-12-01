import type { UiSnapshot } from "@sortedyuan/ui-client";
import type { DesktopNotificationPayload, DesktopWorkspaceEntry } from "../shared/types.js";
import type { ManagedHostTarget } from "./host-supervisor.js";

export interface WorkspaceLiveMeta {
  readonly activeRun: boolean;
  readonly pendingApprovals: number;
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
  readonly done: Promise<void>;
  name: string;
}

interface InternalMeta extends WorkspaceLiveMeta {
  readonly interactionIds: ReadonlySet<string>;
}

/**
 * Maintains one lightweight authenticated SSE + snapshot watcher per running/attached host in the main process
 * so background workspaces continue updating rail badges and firing approval/completion notifications.
 */
export class RuntimeMonitor {
  private readonly watchers = new Map<string, WatchEntry>();
  private readonly meta = new Map<string, InternalMeta>();

  constructor(private readonly options: RuntimeMonitorOptions) {}

  getMeta(workspaceId: string): WorkspaceLiveMeta | undefined {
    const item = this.meta.get(workspaceId);
    return item ? { activeRun: item.activeRun, pendingApprovals: item.pendingApprovals } : undefined;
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
      const done = this.watchTarget(entry, target, controller.signal);
      this.watchers.set(workspace.id, { ...entry, done });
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

  private async refreshSnapshot(entry: WatchEntry, target: ManagedHostTarget, signal: AbortSignal): Promise<void> {
    const response = await fetch(`${target.url}/api/ui/snapshot`, {
      headers: { authorization: `Bearer ${target.token}` },
      redirect: "error",
      signal,
    });
    if (!response.ok || signal.aborted) return;
    const raw: unknown = await response.json();
    if (signal.aborted || !raw || typeof raw !== "object" || Array.isArray(raw)) return;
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
      return;
    }

    const interactionIds = new Set(snapshot.interactions.map((item) => item.id));
    const next: InternalMeta = {
      activeRun: Boolean(snapshot.controls?.busy || snapshot.commands.includes("run.cancel")),
      pendingApprovals: interactionIds.size,
      interactionIds,
    };
    const previous = this.meta.get(entry.workspaceId);
    const changed =
      !previous || previous.activeRun !== next.activeRun || previous.pendingApprovals !== next.pendingApprovals;
    this.meta.set(entry.workspaceId, next);
    if (changed) this.options.onMetaChange();

    if (previous && (this.options.shouldNotify?.(entry.workspaceId) ?? true)) {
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

  private async watchTarget(entry: WatchEntry, target: ManagedHostTarget, signal: AbortSignal): Promise<void> {
    let backoffMs = 500;
    while (!signal.aborted) {
      try {
        await this.refreshSnapshot(entry, target, signal);
        const response = await fetch(`${target.url}/api/ui/events`, {
          headers: { authorization: `Bearer ${target.token}` },
          redirect: "error",
          signal,
        });
        if (!response.ok || !response.body) {
          if (response.status === 401) return;
          throw new Error(`SSE status ${response.status}`);
        }
        backoffMs = 500;
        const reader = response.body.getReader();
        try {
          while (!signal.aborted) {
            const chunk = await reader.read();
            if (chunk.done) break;
            await this.refreshSnapshot(entry, target, signal);
          }
        } finally {
          await reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
      } catch {
        if (signal.aborted) return;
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

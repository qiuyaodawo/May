import type { DesktopWorkspaceEntry, WorkspaceRuntimeSummary } from "../shared/types.js";

export interface WorkspaceSwitcherCallbacks {
  readonly onSelect: (workspaceId: string) => void;
  readonly onAddWorkspace: () => void;
  readonly onOpenAttach: () => void;
  readonly onOpenSettings: (focusWorkspaceId?: string, initialTab?: "general" | "hosts") => void;
  readonly onOpenInFolder: (workspace: DesktopWorkspaceEntry) => void;
  readonly onTogglePin: (workspaceId: string) => void;
  readonly onRestartHost: (workspaceId: string) => void;
  readonly onStopHost: (workspaceId: string) => void;
  readonly onRemoveWorkspace: (workspaceId: string) => void;
  readonly onDetachWorkspace: (workspaceId: string) => void;
}

export function workspaceStatusLabel(summary: WorkspaceRuntimeSummary | undefined): string {
  if (!summary) return "未启动";
  if (summary.status === "starting") return "宿主启动中";
  if (summary.status === "error") return `错误：${summary.error ?? "启动失败"}`;
  if (summary.status === "running") {
    if ((summary.pendingApprovals ?? 0) > 0) return `待确认 (${summary.pendingApprovals})`;
    if (summary.activeRun) return "运行中";
    return "已连接";
  }
  return "未启动";
}

export function workspaceDotClass(summary: WorkspaceRuntimeSummary | undefined): string {
  const status = summary?.status ?? "stopped";
  const hasApproval = (summary?.pendingApprovals ?? 0) > 0;
  if (hasApproval) return "ws-dot status-warn";
  if (status === "running") return summary?.activeRun ? "ws-dot status-running is-busy" : "ws-dot status-running";
  if (status === "starting") return "ws-dot status-starting";
  if (status === "error") return "ws-dot status-error";
  return "ws-dot status-stopped";
}

export function countOtherPendingApprovals(
  workspaces: readonly DesktopWorkspaceEntry[],
  runtimes: ReadonlyMap<string, WorkspaceRuntimeSummary>,
  activeId: string | null,
): number {
  let count = 0;
  for (const ws of workspaces) {
    if (ws.id === activeId) continue;
    count += runtimes.get(ws.id)?.pendingApprovals ?? 0;
  }
  return count;
}

export function formatBadgeCount(count: number): string {
  return count > 9 ? "9+" : String(count);
}

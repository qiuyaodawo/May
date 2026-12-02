import type { DesktopWorkspaceEntry, WorkspaceRuntimeSummary } from "../shared/types.js";
import { btn, el } from "./dom.js";

export interface InboxWorkspaceItem {
  readonly workspace: DesktopWorkspaceEntry;
  readonly runtime?: WorkspaceRuntimeSummary;
  readonly approvals: number;
  readonly summaryText: string;
}

export interface ClassifiedInbox {
  readonly attention: readonly InboxWorkspaceItem[];
  readonly working: readonly InboxWorkspaceItem[];
  readonly idle: readonly InboxWorkspaceItem[];
  readonly attentionCount: number;
}

/**
 * Groups all registered/attached workspaces into three actionable sections:
 * 1. Needs Attention (pending approvals or error/recovery-needed states)
 * 2. Working (actively running or starting agents)
 * 3. Recent / Idle (remaining workspaces)
 */
export function classifyInboxWorkspaces(
  workspaces: readonly DesktopWorkspaceEntry[],
  runtimes: ReadonlyMap<string, WorkspaceRuntimeSummary>,
): ClassifiedInbox {
  const attention: InboxWorkspaceItem[] = [];
  const working: InboxWorkspaceItem[] = [];
  const idle: InboxWorkspaceItem[] = [];

  for (const workspace of workspaces) {
    const runtime = runtimes.get(workspace.id);
    const approvals = runtime?.pendingApprovals ?? 0;

    if (runtime?.status === "error") {
      attention.push({
        workspace,
        runtime,
        approvals: 0,
        summaryText: runtime.error ? `错误：${runtime.error}` : "宿主异常，需要处理",
      });
      continue;
    }
    if (runtime?.status === "running" && approvals > 0) {
      attention.push({
        workspace,
        runtime,
        approvals,
        summaryText: `${approvals} 项待审批`,
      });
      continue;
    }
    if (runtime?.status === "starting" || (runtime?.status === "running" && runtime.activeRun)) {
      working.push({
        workspace,
        runtime,
        approvals: 0,
        summaryText: runtime.status === "starting" ? "宿主启动中" : "Agent 运行中",
      });
      continue;
    }
    idle.push({
      workspace,
      ...(runtime ? { runtime } : {}),
      approvals: 0,
      summaryText: runtime?.status === "running" ? "已连接 · 空闲" : "未启动",
    });
  }

  return {
    attention,
    working,
    idle,
    attentionCount: attention.length,
  };
}

export interface SidebarInboxView {
  readonly root: HTMLElement;
  update(
    workspaces: readonly DesktopWorkspaceEntry[],
    runtimes: ReadonlyMap<string, WorkspaceRuntimeSummary>,
    activeId: string | null,
  ): void;
}

export function createSidebarInbox(options: {
  readonly onSelect: (workspaceId: string) => void;
  readonly onClose: () => void;
}): SidebarInboxView {
  const root = el("section", "sidebar-inbox");
  root.hidden = true;
  root.setAttribute("aria-label", "多工作区收件箱");

  const header = el("div", "sidebar-inbox-header");
  const title = el("span", "sidebar-inbox-title", "收件箱");
  const closeBtn = btn("返回会话", options.onClose, "text-button");
  header.append(title, closeBtn);

  const listWrap = el("div", "sidebar-inbox-body");
  root.append(header, listWrap);

  const renderSection = (
    heading: string,
    sectionClass: string,
    items: readonly InboxWorkspaceItem[],
    activeId: string | null,
    badgeCount?: number,
  ) => {
    const group = el("div", `inbox-section ${sectionClass}`);
    const labelRow = el("div", "inbox-section-header");
    labelRow.append(el("span", "inbox-section-title", heading));
    if (badgeCount !== undefined && badgeCount > 0) {
      labelRow.append(el("span", "inbox-section-badge", String(badgeCount)));
    }
    group.append(labelRow);

    if (items.length === 0) {
      group.append(el("div", "inbox-empty", "暂无项目"));
      return group;
    }

    for (const item of items) {
      const isActive = item.workspace.id === activeId;
      const row = el("button", `inbox-item${isActive ? " is-active" : ""}`);
      row.type = "button";
      row.dataset.workspaceId = item.workspace.id;
      if (isActive) row.setAttribute("aria-current", "true");

      const dotTone =
        item.approvals > 0
          ? "status-warn"
          : item.runtime?.status === "error"
            ? "status-error"
            : item.runtime?.status === "running"
              ? item.runtime.activeRun
                ? "status-running is-busy"
                : "status-running"
              : item.runtime?.status === "starting"
                ? "status-starting"
                : "status-stopped";
      const dot = el("span", `ws-dot ${dotTone}`);
      dot.setAttribute("aria-hidden", "true");

      const meta = el("span", "inbox-item-meta");
      meta.append(
        el("span", "inbox-item-name", item.workspace.name),
        el("span", "inbox-item-status", item.summaryText),
      );
      row.append(dot, meta);

      if (item.approvals > 0) {
        row.append(el("span", "ws-item-badge", item.approvals > 9 ? "9+" : String(item.approvals)));
      }
      row.addEventListener("click", () => options.onSelect(item.workspace.id));
      group.append(row);
    }
    return group;
  };

  return {
    root,
    update(workspaces, runtimes, activeId) {
      const classified = classifyInboxWorkspaces(workspaces, runtimes);
      listWrap.replaceChildren(
        renderSection("待处理", "is-attention", classified.attention, activeId, classified.attentionCount),
        renderSection("运行中", "is-working", classified.working, activeId, classified.working.length),
        renderSection("最近与空闲", "is-idle", classified.idle, activeId),
      );
    },
  };
}

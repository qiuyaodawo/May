import type { DesktopWorkspaceEntry, WorkspaceRuntimeSummary } from "../shared/types.js";
import { btn, el, svgIcon } from "./dom.js";
import { classifyInboxWorkspaces, createSidebarInbox } from "./inbox-view.js";

export interface WorkspaceSwitcherCallbacks {
  readonly onSelect: (workspaceId: string) => void;
  readonly onAddWorkspace: () => void;
  readonly onOpenAttach: () => void;
  readonly onOpenSettings: (focusWorkspaceId?: string) => void;
  readonly onOpenInFolder: (workspace: DesktopWorkspaceEntry) => void;
  readonly onTogglePin: (workspaceId: string) => void;
  readonly onRestartHost: (workspaceId: string) => void;
  readonly onStopHost: (workspaceId: string) => void;
  readonly onRemoveWorkspace: (workspaceId: string) => void;
  readonly onDetachWorkspace: (workspaceId: string) => void;
}

export interface WorkspaceSwitcherView {
  readonly root: HTMLElement;
  readonly inboxPanel: HTMLElement;
  readonly footerActions: HTMLElement;
  attachInboxHost(sidebar: HTMLElement | null): void;
  update(
    workspaces: readonly DesktopWorkspaceEntry[],
    runtimes: ReadonlyMap<string, WorkspaceRuntimeSummary>,
    activeId: string | null,
  ): void;
  close(): void;
  dispose(): void;
}

function statusLabel(summary: WorkspaceRuntimeSummary | undefined): string {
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

function dotClass(summary: WorkspaceRuntimeSummary | undefined): string {
  const status = summary?.status ?? "stopped";
  const hasApproval = (summary?.pendingApprovals ?? 0) > 0;
  if (hasApproval) return "ws-dot status-warn";
  if (status === "running") return summary?.activeRun ? "ws-dot status-running is-busy" : "ws-dot status-running";
  if (status === "starting") return "ws-dot status-starting";
  if (status === "error") return "ws-dot status-error";
  return "ws-dot status-stopped";
}

export function createWorkspaceSwitcher(callbacks: WorkspaceSwitcherCallbacks): WorkspaceSwitcherView {
  const root = el("div", "ws-switcher");

  const trigger = el("button", "ws-switcher-trigger");
  trigger.type = "button";
  trigger.setAttribute("aria-label", "切换工作区");
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");

  const triggerDot = el("span", "ws-dot status-stopped");
  triggerDot.setAttribute("aria-hidden", "true");
  const triggerName = el("span", "ws-switcher-name", "MaybeCode");
  const triggerBadge = el("span", "ws-switcher-badge");
  triggerBadge.hidden = true;
  const triggerChevron = svgIcon("chevron", 13);
  trigger.append(triggerDot, triggerName, triggerBadge, triggerChevron);

  const inboxToggle = el("button", "icon-button ws-inbox-toggle");
  inboxToggle.type = "button";
  inboxToggle.setAttribute("aria-label", "切换多工作区收件箱");
  inboxToggle.setAttribute("aria-pressed", "false");
  inboxToggle.title = "多工作区收件箱";
  const inboxBadge = el("span", "ws-inbox-badge");
  inboxBadge.hidden = true;
  inboxToggle.append(svgIcon("inbox", 14), inboxBadge);

  root.append(trigger, inboxToggle);

  let inboxOpen = false;
  let hostedSidebar: HTMLElement | null = null;
  const syncInboxVisibility = () => {
    inboxView.root.hidden = !inboxOpen;
    inboxToggle.setAttribute("aria-pressed", String(inboxOpen));
    inboxToggle.classList.toggle("active", inboxOpen);
    if (hostedSidebar) {
      hostedSidebar.classList.toggle("is-inbox-open", inboxOpen);
    }
  };
  const inboxView = createSidebarInbox({
    onSelect: (workspaceId) => {
      inboxOpen = false;
      syncInboxVisibility();
      callbacks.onSelect(workspaceId);
    },
    onClose: () => {
      inboxOpen = false;
      syncInboxVisibility();
    },
  });
  inboxToggle.addEventListener("click", () => {
    closePopover();
    inboxOpen = !inboxOpen;
    syncInboxVisibility();
  });

  const footerActions = el("div", "desktop-footer-actions");
  const attachIconBtn = el("button", "icon-button");
  attachIconBtn.type = "button";
  attachIconBtn.setAttribute("aria-label", "附着终端 /web 会话");
  attachIconBtn.title = "附着终端 /web 会话";
  attachIconBtn.append(svgIcon("plug", 14));
  attachIconBtn.addEventListener("click", () => {
    closePopover();
    callbacks.onOpenAttach();
  });

  const settingsIconBtn = el("button", "icon-button");
  settingsIconBtn.type = "button";
  settingsIconBtn.setAttribute("aria-label", "桌面设置与宿主日志");
  settingsIconBtn.title = "桌面设置与宿主日志 (Ctrl/Cmd + ,)";
  settingsIconBtn.append(svgIcon("settings", 14));
  settingsIconBtn.addEventListener("click", () => {
    closePopover();
    callbacks.onOpenSettings(currentActiveId ?? undefined);
  });
  footerActions.append(attachIconBtn, settingsIconBtn);

  let currentWorkspaces: readonly DesktopWorkspaceEntry[] = [];
  let currentRuntimes: ReadonlyMap<string, WorkspaceRuntimeSummary> = new Map();
  let currentActiveId: string | null = null;

  let popover: HTMLElement | null = null;
  let contextMenu: HTMLElement | null = null;

  const closeContextMenu = () => {
    if (contextMenu) {
      contextMenu.remove();
      contextMenu = null;
    }
  };

  const closePopover = () => {
    closeContextMenu();
    if (popover) {
      popover.remove();
      popover = null;
      trigger.setAttribute("aria-expanded", "false");
    }
  };

  const onWindowPointerDown = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (contextMenu && !contextMenu.contains(target)) {
      closeContextMenu();
    }
    if (popover && !popover.contains(target) && !trigger.contains(target) && !contextMenu?.contains(target)) {
      closePopover();
    }
  };

  const onWindowKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    if (contextMenu) {
      closeContextMenu();
    } else if (popover) {
      closePopover();
      trigger.focus();
    }
  };

  const onWindowResize = () => closePopover();

  window.addEventListener("mousedown", onWindowPointerDown);
  window.addEventListener("keydown", onWindowKeyDown);
  window.addEventListener("resize", onWindowResize);

  const openContextMenu = (event: MouseEvent, workspace: DesktopWorkspaceEntry, runtime?: WorkspaceRuntimeSummary) => {
    event.preventDefault();
    event.stopPropagation();
    closeContextMenu();
    const menu = el("div", "ws-context-menu");
    menu.setAttribute("role", "menu");

    const title = el("div", "ws-menu-header");
    title.append(el("div", "ws-menu-name", workspace.name), el("div", "ws-menu-path", workspace.path));
    menu.append(title);

    const addItem = (label: string, onClick: () => void, danger = false) => {
      const item = btn(
        label,
        () => {
          closePopover();
          onClick();
        },
        `ws-menu-item${danger ? " danger" : ""}`,
      );
      item.setAttribute("role", "menuitem");
      menu.append(item);
    };

    if (workspace.kind === "managed") {
      addItem("在文件夹中打开", () => callbacks.onOpenInFolder(workspace));
      addItem(workspace.pinned ? "取消置顶" : "置顶工作区", () => callbacks.onTogglePin(workspace.id));
      addItem("查看宿主日志", () => callbacks.onOpenSettings(workspace.id));
      addItem("重启本地宿主", () => callbacks.onRestartHost(workspace.id));
      if (runtime?.status === "running" || runtime?.status === "starting") {
        addItem("停止本地宿主", () => callbacks.onStopHost(workspace.id));
      }
      addItem("从列表移除", () => callbacks.onRemoveWorkspace(workspace.id), true);
    } else {
      addItem("断开附着（不停止外部进程）", () => callbacks.onDetachWorkspace(workspace.id), true);
    }

    document.body.append(menu);
    const rect = menu.getBoundingClientRect();
    const left = Math.min(event.clientX + 6, Math.max(8, window.innerWidth - rect.width - 8));
    const top = Math.min(event.clientY, Math.max(8, window.innerHeight - rect.height - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    contextMenu = menu;
  };

  const renderPopoverContents = (container: HTMLElement) => {
    container.replaceChildren();
    container.append(el("div", "ws-pop-label", "工作区"));

    if (currentWorkspaces.length === 0) {
      container.append(el("div", "ws-pop-empty", "尚未添加工作区"));
    } else {
      currentWorkspaces.forEach((workspace, index) => {
        const runtime = currentRuntimes.get(workspace.id);
        const isActive = workspace.id === currentActiveId;
        const item = el(
          "button",
          `ws-item${isActive ? " is-active" : ""}${workspace.kind === "attached" ? " is-attached" : ""}`,
        );
        item.type = "button";
        item.setAttribute("role", "menuitem");
        item.dataset.workspaceId = workspace.id;
        if (isActive) item.setAttribute("aria-current", "true");
        item.title = `${workspace.name}\n${workspace.path}\n状态：${statusLabel(runtime)}`;

        const dot = el("span", dotClass(runtime));
        dot.setAttribute("aria-hidden", "true");
        const meta = el("span", "ws-item-meta");
        meta.append(
          el("span", "ws-item-name", workspace.name),
          el("span", "ws-item-path", workspace.kind === "attached" ? `已附着 · ${workspace.path}` : workspace.path),
        );
        item.append(dot, meta);

        const approvals = runtime?.pendingApprovals ?? 0;
        if (approvals > 0) {
          const badge = el("span", "ws-item-badge", approvals > 9 ? "9+" : String(approvals));
          badge.setAttribute("aria-label", `${approvals} 项待确认`);
          item.append(badge);
        } else if (index < 9) {
          item.append(el("span", "ws-item-shortcut", `^${index + 1}`));
        }

        item.addEventListener("click", () => {
          closePopover();
          callbacks.onSelect(workspace.id);
        });
        item.addEventListener("contextmenu", (event) => openContextMenu(event, workspace, runtime));
        container.append(item);
      });
    }

    container.append(el("div", "ws-pop-sep"));

    const addAction = (iconName: "plus" | "plug" | "settings", label: string, onClick: () => void) => {
      const action = el("button", "ws-pop-action");
      action.type = "button";
      action.setAttribute("role", "menuitem");
      action.append(svgIcon(iconName, 14), el("span", "", label));
      action.addEventListener("click", () => {
        closePopover();
        onClick();
      });
      container.append(action);
    };

    addAction("plus", "打开本地项目文件夹…", () => callbacks.onAddWorkspace());
    addAction("plug", "附着终端 /web 会话", () => callbacks.onOpenAttach());
    addAction("settings", "桌面设置与宿主日志", () => callbacks.onOpenSettings(currentActiveId ?? undefined));
  };

  const openPopover = () => {
    if (popover) {
      closePopover();
      return;
    }
    const menu = el("div", "ws-switcher-popover");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "工作区切换菜单");
    renderPopoverContents(menu);
    document.body.append(menu);

    const rect = trigger.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - menuRect.width - 8));
    const top = Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - menuRect.height - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    popover = menu;
    trigger.setAttribute("aria-expanded", "true");
  };

  trigger.addEventListener("click", openPopover);
  trigger.addEventListener("contextmenu", (event) => {
    const active = currentWorkspaces.find((item) => item.id === currentActiveId);
    if (active) openContextMenu(event, active, currentRuntimes.get(active.id));
  });

  return {
    root,
    inboxPanel: inboxView.root,
    footerActions,
    attachInboxHost(sidebar) {
      if (hostedSidebar && hostedSidebar !== sidebar) {
        hostedSidebar.classList.remove("is-inbox-open");
      }
      hostedSidebar = sidebar;
      if (sidebar) {
        const brandEl = sidebar.querySelector(".brand");
        if (brandEl && brandEl.nextSibling !== inboxView.root) {
          sidebar.insertBefore(inboxView.root, brandEl.nextSibling);
        } else if (!brandEl && inboxView.root.parentElement !== sidebar) {
          sidebar.prepend(inboxView.root);
        }
      } else if (inboxView.root.parentElement) {
        inboxView.root.remove();
      }
      syncInboxVisibility();
    },
    update(workspaces, runtimes, activeId) {
      currentWorkspaces = workspaces;
      currentRuntimes = runtimes;
      currentActiveId = activeId;

      const active = workspaces.find((item) => item.id === activeId);
      const activeRuntime = active ? runtimes.get(active.id) : undefined;
      trigger.dataset.workspaceId = active?.id ?? "";
      triggerName.textContent = active?.name ?? "MaybeCode";
      triggerDot.className = dotClass(activeRuntime);
      trigger.title = active
        ? `${active.name}\n${active.path}\n状态：${statusLabel(activeRuntime)}`
        : "切换或打开工作区";

      let otherApprovals = 0;
      for (const ws of workspaces) {
        if (ws.id === activeId) continue;
        otherApprovals += runtimes.get(ws.id)?.pendingApprovals ?? 0;
      }
      if (otherApprovals > 0) {
        triggerBadge.hidden = false;
        triggerBadge.textContent = otherApprovals > 9 ? "9+" : String(otherApprovals);
        triggerBadge.setAttribute("aria-label", `其他工作区有 ${otherApprovals} 项待确认`);
      } else {
        triggerBadge.hidden = true;
        triggerBadge.textContent = "";
      }

      const classified = classifyInboxWorkspaces(workspaces, runtimes);
      if (classified.attentionCount > 0) {
        inboxBadge.hidden = false;
        inboxBadge.textContent = classified.attentionCount > 9 ? "9+" : String(classified.attentionCount);
      } else {
        inboxBadge.hidden = true;
        inboxBadge.textContent = "";
      }
      inboxView.update(workspaces, runtimes, activeId);

      if (popover) renderPopoverContents(popover);
    },
    close: closePopover,
    dispose() {
      closePopover();
      window.removeEventListener("mousedown", onWindowPointerDown);
      window.removeEventListener("keydown", onWindowKeyDown);
      window.removeEventListener("resize", onWindowResize);
    },
  };
}

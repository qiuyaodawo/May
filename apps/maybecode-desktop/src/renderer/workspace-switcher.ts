import type { DesktopWorkspaceEntry, WorkspaceRuntimeSummary } from "../shared/types.js";
import { el, svgIcon } from "./dom.js";
import { classifyInboxWorkspaces, createSidebarInbox } from "./inbox-view.js";
import { createWorkspaceContextMenu, renderWorkspacePopoverContents } from "./workspace-switcher-menus.js";
import {
  countOtherPendingApprovals,
  formatBadgeCount,
  workspaceDotClass,
  workspaceStatusLabel,
  type WorkspaceSwitcherCallbacks,
} from "./workspace-switcher-model.js";

export type { WorkspaceSwitcherCallbacks };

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

export function createWorkspaceSwitcher(callbacks: WorkspaceSwitcherCallbacks): WorkspaceSwitcherView {
  const controller = new AbortController();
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
  trigger.append(triggerDot, triggerName, triggerBadge, svgIcon("chevron", 13));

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
    if (hostedSidebar) hostedSidebar.classList.toggle("is-inbox-open", inboxOpen);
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

  window.addEventListener(
    "mousedown",
    (event) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (contextMenu && !contextMenu.contains(target)) closeContextMenu();
      if (popover && !popover.contains(target) && !trigger.contains(target) && !contextMenu?.contains(target)) {
        closePopover();
      }
    },
    { signal: controller.signal },
  );

  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape") return;
      if (contextMenu) {
        closeContextMenu();
      } else if (popover) {
        closePopover();
        trigger.focus();
      }
    },
    { signal: controller.signal },
  );

  window.addEventListener("resize", closePopover, { signal: controller.signal });

  const openContextMenu = (event: MouseEvent, workspace: DesktopWorkspaceEntry, runtime?: WorkspaceRuntimeSummary) => {
    event.preventDefault();
    event.stopPropagation();
    closeContextMenu();
    contextMenu = createWorkspaceContextMenu({
      event,
      workspace,
      ...(runtime ? { runtime } : {}),
      callbacks,
      closeAll: closePopover,
    });
  };

  const refreshPopover = (container: HTMLElement) => {
    renderWorkspacePopoverContents({
      container,
      workspaces: currentWorkspaces,
      runtimes: currentRuntimes,
      activeId: currentActiveId,
      callbacks,
      closePopover,
      openContextMenu,
    });
  };

  const openPopover = () => {
    if (popover) {
      closePopover();
      return;
    }
    const menu = el("div", "ws-switcher-popover");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "工作区切换菜单");
    refreshPopover(menu);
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
      if (hostedSidebar && hostedSidebar !== sidebar) hostedSidebar.classList.remove("is-inbox-open");
      hostedSidebar = sidebar;
      if (sidebar) {
        const brandEl = sidebar.querySelector(".brand");
        if (brandEl && brandEl.nextSibling !== inboxView.root)
          sidebar.insertBefore(inboxView.root, brandEl.nextSibling);
        else if (!brandEl && inboxView.root.parentElement !== sidebar) sidebar.prepend(inboxView.root);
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
      triggerDot.className = workspaceDotClass(activeRuntime);
      trigger.title = active
        ? `${active.name}\n${active.path}\n状态：${workspaceStatusLabel(activeRuntime)}`
        : "切换或打开工作区";

      const otherApprovals = countOtherPendingApprovals(workspaces, runtimes, activeId);
      triggerBadge.hidden = otherApprovals === 0;
      triggerBadge.textContent = otherApprovals > 0 ? formatBadgeCount(otherApprovals) : "";
      if (otherApprovals > 0) triggerBadge.setAttribute("aria-label", `其他工作区有 ${otherApprovals} 项待确认`);

      const classified = classifyInboxWorkspaces(workspaces, runtimes);
      inboxBadge.hidden = classified.attentionCount === 0;
      const inboxLabel =
        classified.attentionCount > 0 ? `多工作区收件箱（${classified.attentionCount} 项待处理）` : "多工作区收件箱";
      inboxToggle.title = inboxLabel;
      inboxToggle.setAttribute("aria-label", classified.attentionCount > 0 ? inboxLabel : "切换多工作区收件箱");
      inboxView.update(workspaces, runtimes, activeId);
      if (popover) refreshPopover(popover);
    },
    close: closePopover,
    dispose() {
      closePopover();
      controller.abort();
    },
  };
}

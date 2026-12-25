import type { DesktopWorkspaceEntry, WorkspaceRuntimeSummary } from "../shared/types.js";
import { btn, el, svgIcon } from "./dom.js";
import {
  formatBadgeCount,
  workspaceDotClass,
  workspaceStatusLabel,
  type WorkspaceSwitcherCallbacks,
} from "./workspace-switcher-model.js";

export function createWorkspaceContextMenu(options: {
  readonly event: MouseEvent;
  readonly workspace: DesktopWorkspaceEntry;
  readonly runtime?: WorkspaceRuntimeSummary;
  readonly callbacks: WorkspaceSwitcherCallbacks;
  readonly closeAll: () => void;
}): HTMLElement {
  const { event, workspace, runtime, callbacks, closeAll } = options;
  const menu = el("div", "ws-context-menu");
  menu.setAttribute("role", "menu");

  const title = el("div", "ws-menu-header");
  title.append(el("div", "ws-menu-name", workspace.name), el("div", "ws-menu-path", workspace.path));
  menu.append(title);

  const addItem = (label: string, onClick: () => void, danger = false) => {
    const item = btn(
      label,
      () => {
        closeAll();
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
    addItem("查看宿主日志", () => callbacks.onOpenSettings(workspace.id, "hosts"));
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
  return menu;
}

export function renderWorkspacePopoverContents(options: {
  readonly container: HTMLElement;
  readonly workspaces: readonly DesktopWorkspaceEntry[];
  readonly runtimes: ReadonlyMap<string, WorkspaceRuntimeSummary>;
  readonly activeId: string | null;
  readonly callbacks: WorkspaceSwitcherCallbacks;
  readonly closePopover: () => void;
  readonly openContextMenu: (
    event: MouseEvent,
    workspace: DesktopWorkspaceEntry,
    runtime?: WorkspaceRuntimeSummary,
  ) => void;
}): void {
  const { container, workspaces, runtimes, activeId, callbacks, closePopover, openContextMenu } = options;
  container.replaceChildren();
  container.append(el("div", "ws-pop-label", "工作区"));

  if (workspaces.length === 0) {
    container.append(el("div", "ws-pop-empty", "尚未添加工作区"));
  } else {
    workspaces.forEach((workspace, index) => {
      const runtime = runtimes.get(workspace.id);
      const isActive = workspace.id === activeId;
      const item = el(
        "button",
        `ws-item${isActive ? " is-active" : ""}${workspace.kind === "attached" ? " is-attached" : ""}`,
      );
      item.type = "button";
      item.setAttribute("role", "menuitem");
      item.dataset.workspaceId = workspace.id;
      if (isActive) item.setAttribute("aria-current", "true");
      item.title = `${workspace.name}\n${workspace.path}\n状态：${workspaceStatusLabel(runtime)}`;

      const dot = el("span", workspaceDotClass(runtime));
      dot.setAttribute("aria-hidden", "true");
      const meta = el("span", "ws-item-meta");
      meta.append(
        el("span", "ws-item-name", workspace.name),
        el("span", "ws-item-path", workspace.kind === "attached" ? `已附着 · ${workspace.path}` : workspace.path),
      );
      item.append(dot, meta);

      const approvals = runtime?.pendingApprovals ?? 0;
      if (approvals > 0) {
        const badge = el("span", "ws-item-badge", formatBadgeCount(approvals));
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
  addAction("settings", "桌面设置与宿主日志", () => callbacks.onOpenSettings(activeId ?? undefined));
}

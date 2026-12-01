import type { DesktopWorkspaceEntry, WorkspaceRuntimeSummary } from "../shared/types.js";
import { btn, el, svgIcon, workspaceInitial } from "./dom.js";

export interface ProjectRailCallbacks {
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

export interface ProjectRailView {
  readonly root: HTMLElement;
  update(
    workspaces: readonly DesktopWorkspaceEntry[],
    runtimes: ReadonlyMap<string, WorkspaceRuntimeSummary>,
    activeId: string | null,
  ): void;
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

export function createProjectRail(callbacks: ProjectRailCallbacks): ProjectRailView {
  const root = el("nav", "project-rail");
  root.setAttribute("aria-label", "工作区切换栏");

  const topBrand = el("div", "rail-brand");
  topBrand.setAttribute("title", "MaybeCode Desktop");
  topBrand.append(el("span", "rail-brand-mark", "M"));

  const list = el("div", "rail-list");
  list.setAttribute("role", "list");

  const actions = el("div", "rail-actions");
  const addBtn = el("button", "rail-action");
  addBtn.type = "button";
  addBtn.setAttribute("aria-label", "打开本地项目");
  addBtn.title = "打开本地项目文件夹";
  addBtn.append(svgIcon("plus", 17));
  addBtn.addEventListener("click", () => callbacks.onAddWorkspace());

  const attachBtn = el("button", "rail-action");
  attachBtn.type = "button";
  attachBtn.setAttribute("aria-label", "附着终端 /web 会话");
  attachBtn.title = "附着终端 /web 会话";
  attachBtn.append(svgIcon("plug", 16));
  attachBtn.addEventListener("click", () => callbacks.onOpenAttach());

  const settingsBtn = el("button", "rail-action");
  settingsBtn.type = "button";
  settingsBtn.setAttribute("aria-label", "桌面设置与宿主日志");
  settingsBtn.title = "设置与宿主日志 (Ctrl/Cmd + ,)";
  settingsBtn.append(svgIcon("settings", 16));
  settingsBtn.addEventListener("click", () => callbacks.onOpenSettings());

  actions.append(addBtn, attachBtn, settingsBtn);
  root.append(topBrand, list, actions);

  let contextMenu: HTMLElement | null = null;

  const closeMenu = () => {
    if (contextMenu) {
      contextMenu.remove();
      contextMenu = null;
    }
  };

  const onWindowPointerDown = (event: MouseEvent) => {
    if (contextMenu && event.target instanceof Node && !contextMenu.contains(event.target)) {
      closeMenu();
    }
  };
  const onWindowKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") closeMenu();
  };
  window.addEventListener("mousedown", onWindowPointerDown);
  window.addEventListener("keydown", onWindowKeyDown);

  const openContextMenu = (event: MouseEvent, workspace: DesktopWorkspaceEntry, runtime?: WorkspaceRuntimeSummary) => {
    event.preventDefault();
    closeMenu();
    const menu = el("div", "rail-context-menu");
    menu.setAttribute("role", "menu");

    const title = el("div", "rail-menu-header");
    title.append(el("div", "rail-menu-name", workspace.name), el("div", "rail-menu-path", workspace.path));
    menu.append(title);

    const addItem = (label: string, onClick: () => void, danger = false) => {
      const item = btn(
        label,
        () => {
          closeMenu();
          onClick();
        },
        `rail-menu-item${danger ? " danger" : ""}`,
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

  return {
    root,
    update(workspaces, runtimes, activeId) {
      list.replaceChildren();
      workspaces.forEach((workspace, index) => {
        const runtime = runtimes.get(workspace.id);
        const item = el("button", "rail-item");
        item.type = "button";
        item.setAttribute("role", "listitem");
        item.dataset.workspaceId = workspace.id;
        const isActive = workspace.id === activeId;
        if (isActive) {
          item.classList.add("is-active");
          item.setAttribute("aria-current", "true");
        }
        if (workspace.kind === "attached") item.classList.add("is-attached");
        if (workspace.pinned) item.classList.add("is-pinned");

        const shortcutHint = index < 9 ? ` · Ctrl/Cmd+${index + 1}` : "";
        item.title = `${workspace.name}\n${workspace.path}\n状态：${statusLabel(runtime)}${shortcutHint}`;
        item.setAttribute("aria-label", `${workspace.name}（${statusLabel(runtime)}）`);

        const glyph = el("span", "rail-glyph", workspaceInitial(workspace.name));
        item.append(glyph);

        const dot = el("span", `rail-dot status-${runtime?.status ?? "stopped"}`);
        if (runtime?.activeRun) dot.classList.add("is-busy");
        dot.setAttribute("aria-hidden", "true");
        item.append(dot);

        const approvals = runtime?.pendingApprovals ?? 0;
        if (approvals > 0) {
          const badge = el("span", "rail-badge", approvals > 9 ? "9+" : String(approvals));
          badge.setAttribute("aria-label", `${approvals} 项待确认`);
          item.append(badge);
        }

        item.addEventListener("click", () => callbacks.onSelect(workspace.id));
        item.addEventListener("contextmenu", (event) => openContextMenu(event, workspace, runtime));
        list.append(item);
      });
    },
    dispose() {
      closeMenu();
      window.removeEventListener("mousedown", onWindowPointerDown);
      window.removeEventListener("keydown", onWindowKeyDown);
    },
  };
}

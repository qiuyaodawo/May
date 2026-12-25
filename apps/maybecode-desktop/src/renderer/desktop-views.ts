import type { DesktopWorkspaceEntry } from "../shared/types.js";
import { btn, el, svgIcon } from "./dom.js";

function createActionCard(options: {
  readonly icon: "folder" | "plug";
  readonly title: string;
  readonly description: string;
  readonly primary?: boolean;
  readonly onClick: () => void;
}): HTMLButtonElement {
  const card = el("button", `desktop-action-card${options.primary ? " is-primary" : ""}`);
  card.type = "button";
  const iconWrap = el("span", "desktop-action-card-icon");
  iconWrap.setAttribute("aria-hidden", "true");
  iconWrap.append(svgIcon(options.icon, 16));

  const copy = el("span", "desktop-action-card-copy");
  copy.append(
    el("span", "desktop-action-card-title", options.title),
    el("span", "desktop-action-card-desc", options.description),
  );

  const arrow = el("span", "desktop-action-card-arrow");
  arrow.setAttribute("aria-hidden", "true");
  arrow.append(svgIcon("arrowRight", 14));

  card.append(iconWrap, copy, arrow);
  card.addEventListener("click", options.onClick);
  return card;
}

export function createEmptyStateCard(callbacks: {
  readonly onAddWorkspace: () => void;
  readonly onOpenAttach: () => void;
}): HTMLElement {
  const card = el("section", "desktop-empty");
  const mark = el("div", "desktop-empty-mark");
  mark.setAttribute("aria-hidden", "true");
  mark.append(svgIcon("terminal", 18));

  const header = el("div", "desktop-empty-header");
  header.append(
    mark,
    el("h1", "desktop-empty-title", "MaybeCode Desktop"),
    el("p", "desktop-empty-sub", "本地优先的代码 Agent 工作台，为每个项目启动独立宿主与隔离会话。"),
  );

  const actions = el("div", "desktop-action-cards");
  actions.append(
    createActionCard({
      icon: "folder",
      title: "打开本地项目文件夹",
      description: "自动托管本地宿主并持久化会话历史与 Diff 审查",
      primary: true,
      onClick: callbacks.onAddWorkspace,
    }),
    createActionCard({
      icon: "plug",
      title: "附着终端 /web 会话",
      description: "连接已在终端中启动的本地服务，断开不会终止进程",
      onClick: callbacks.onOpenAttach,
    }),
  );

  card.append(header, actions);
  return card;
}

export function createHostStateCard(options: {
  readonly workspace: DesktopWorkspaceEntry;
  readonly kind: "starting" | "error";
  readonly errorMessage?: string;
  readonly onOpenAttach: () => void;
  readonly onDetachWorkspace: (workspaceId: string) => void;
  readonly onRetryStart: (workspaceId: string) => void;
  readonly onOpenSettings: (workspaceId: string) => void;
  readonly onOpenInFolder: (workspaceId: string) => void;
}): HTMLElement {
  const { workspace, kind, errorMessage } = options;
  const card = el("section", "desktop-host-state");
  if (kind === "starting") {
    const badge = el("div", "desktop-state-badge");
    badge.append(el("div", "desktop-spinner"));
    card.append(badge, el("h2", "", `正在启动 ${workspace.name}`), el("p", "desktop-host-path", workspace.path));
    return card;
  }

  const badge = el("div", "desktop-state-badge is-error");
  badge.append(svgIcon("alert", 18));
  card.append(
    badge,
    el("h2", "", `无法连接到 ${workspace.name}`),
    el("p", "desktop-host-path", workspace.path),
    el("p", "desktop-error-detail", errorMessage ?? "本地宿主启动失败。"),
  );
  const actions = el("div", "desktop-empty-actions");
  if (workspace.kind === "attached") {
    actions.append(
      btn("重新附着", options.onOpenAttach, "button primary"),
      btn("断开附着", () => options.onDetachWorkspace(workspace.id), "button"),
    );
  } else {
    actions.append(
      btn("重试启动", () => options.onRetryStart(workspace.id), "button primary"),
      btn("查看宿主日志", () => options.onOpenSettings(workspace.id), "button"),
      btn("在文件夹中打开", () => options.onOpenInFolder(workspace.id), "button ghost"),
    );
  }
  card.append(actions);
  return card;
}

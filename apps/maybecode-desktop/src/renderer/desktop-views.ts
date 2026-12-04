import type { DesktopWorkspaceEntry } from "../shared/types.js";
import { btn, el, svgIcon } from "./dom.js";

export function createEmptyStateCard(callbacks: {
  readonly onAddWorkspace: () => void;
  readonly onOpenAttach: () => void;
}): HTMLElement {
  const card = el("section", "desktop-empty");
  card.append(
    el("h1", "desktop-empty-title", "MaybeCode Desktop"),
    el("p", "desktop-empty-sub", "打开本地项目文件夹以启动隔离宿主，或附着终端中的 /web 会话。"),
  );
  const actions = el("div", "desktop-empty-actions");
  actions.append(
    btn("打开本地项目文件夹", callbacks.onAddWorkspace, "button primary"),
    btn("附着终端 /web 会话", callbacks.onOpenAttach, "button"),
  );
  card.append(actions);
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
    card.append(
      el("div", "desktop-spinner"),
      el("h2", "", `正在启动 ${workspace.name}`),
      el("p", "desktop-muted", workspace.path),
    );
    return card;
  }

  card.append(
    svgIcon("alert", 20),
    el("h2", "", `无法连接到 ${workspace.name}`),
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
      btn("在文件夹中打开", () => options.onOpenInFolder(workspace.id), "button"),
    );
  }
  card.append(actions);
  return card;
}

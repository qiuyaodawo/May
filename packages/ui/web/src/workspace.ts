import type { UiClient, UiClientState, UiForkPoint, UiWorkspaceDiff } from "@sortedyuan/ui-client";
import { button, element, icon } from "./components.js";
import { formatDiffCommentsForPrompt, type DiffLineComment } from "./diff-comments.js";
import { renderDiffView, type DiffViewState } from "./diff-view.js";
import { createModalDialog } from "./primitives/index.js";
import { createUiTasks } from "./tasks.js";

/** @experimental */
export interface WorkspaceUiOptions {
  readonly onAddReviewComment?: (comment: Omit<DiffLineComment, "id">) => void;
  readonly onSendReviewComment?: (text: string) => Promise<void>;
}

/**
 * 工作区版本信息和分支入口使用宿主提供的结构化状态。
 * @experimental
 */
export function createWorkspaceUI(client: UiClient, options: WorkspaceUiOptions = {}) {
  const status = button(
    "",
    () => {
      if (state.snapshot?.worktrees !== undefined) openWorktrees();
    },
    "workspace-git-status",
  );
  status.setAttribute("aria-label", "当前 Git branch，点击管理 worktree");
  const actions = element("div", "workspace-version-actions");
  const changes = button("", () => viewChanges("session"), "topbar-action");
  changes.append(icon("diff"), element("span", "", "查看文件变化"));
  actions.append(changes);
  const dialog = element("dialog", "workspace-dialog");
  dialog.setAttribute("aria-label", "工作区版本与分支");
  const content = element("div", "workspace-dialog-body");
  const error = element("p", "dialog-error");
  error.setAttribute("role", "alert");
  const footer = element("div", "workspace-dialog-footer");
  const close = button("关闭", () => dialog.close());
  footer.append(close);
  dialog.append(content, error, footer);

  let state = client.state;
  let diff: UiWorkspaceDiff | null | undefined;
  const diffState: DiffViewState = { selectedFile: 0, searchText: "", layoutMode: "unified", patchScroll: undefined };
  let forkPointId: string | undefined;
  let mode: "fork" | "diff" | "worktrees" | undefined;
  let signature = "";
  const report = (value: unknown) => {
    error.textContent = value instanceof Error ? value.message : "操作失败。";
  };
  const tasks = createUiTasks(report);
  const hasCommand = (name: string) => Boolean(state.snapshot?.commands.includes(name));
  const ready = (name: string) =>
    state.connection === "connected" && !state.busy && !state.selecting && hasCommand(name);

  function show(nextMode: typeof mode) {
    mode = nextMode;
    error.textContent = "";
    dialog.dataset.mode = nextMode ?? "";
    if (!dialog.open) dialog.showModal();
  }

  function renderFork() {
    const point = state.snapshot?.forkPoints?.find((item) => item.id === forkPointId);
    content.replaceChildren(element("h2", "", "创建 Session 分支"));
    if (!point) {
      content.append(element("p", "", "历史位置已不可用，请关闭后重新选择。"));
      return;
    }
    content.append(
      element("p", "detail-note", new Date(point.createdAt).toLocaleString()),
      element("pre", "fork-preview", point.userPreview),
      element("pre", "fork-preview", point.assistantPreview),
    );
    if (point.branch || point.commit)
      content.append(
        element("p", "checkpoint-version", [point.branch, point.commit?.slice(0, 12)].filter(Boolean).join(" · ")),
      );
    if (!point.available) content.append(element("p", "dialog-error", point.reason ?? "该历史位置无法恢复。"));
    const forkActions = element("div", "dialog-actions");
    const current = button("当前工作区", () => tasks.run(fork("current")));
    current.disabled = !point.available || !ready("session.fork");
    const separate = button("新建 worktree", () => tasks.run(fork("worktree")), "button primary");
    separate.disabled = !point.available || !point.worktreeAvailable || !ready("session.fork");
    forkActions.append(current, separate);
    content.append(
      element("p", "detail-note", "当前工作区保留现有文件与 Git branch；新建 worktree 使用该回复关联的 commit。"),
      forkActions,
    );
    if (!point.worktreeAvailable)
      content.append(element("p", "detail-note", "该位置没有可用于创建 worktree 的文件版本。"));
  }

  async function fork(workspaceMode: "current" | "worktree") {
    if (!forkPointId) return;
    try {
      await client.command("session.fork", { pointId: forkPointId, mode: workspaceMode });
      dialog.close();
    } catch (value) {
      report(value);
    }
  }

  function viewChanges(scope: "run" | "session" | "workspace", runId?: string) {
    show("diff");
    content.replaceChildren(element("p", "detail-note", "正在读取文件变化…"));
    tasks.run(
      client.command("changes.view", { scope, ...(runId ? { runId } : {}) }).then(() => {
        if (!client.state.diff) content.replaceChildren(element("p", "detail-note", "宿主未提供文件变化。"));
      }),
    );
  }

  function renderCurrentDiff() {
    if (!diff) return;
    renderDiffView(
      content,
      diff,
      diffState,
      {
        ready,
        hasCommand,
        onViewScope: (scope) => viewChanges(scope),
        onPreviewRestore: (runId, path) => {
          tasks.run(client.command("changes.restore.preview", { runId, path }));
        },
        onApplyRestore: (previewId) => {
          tasks.run(client.command("changes.restore.apply", { previewId }).then(() => dialog.close()));
        },
        ...(options.onAddReviewComment ? { onAddReviewComment: options.onAddReviewComment } : {}),
        onSendReviewComment: (comment) => {
          const text = formatDiffCommentsForPrompt([{ ...comment, id: "send-now" }]);
          const work = options.onSendReviewComment
            ? options.onSendReviewComment(text)
            : client.command("message.submit", { text });
          tasks.run(work.then(() => dialog.close()));
        },
      },
      renderCurrentDiff,
    );
  }

  function openWorktrees() {
    show("worktrees");
    renderWorktrees();
  }

  function renderWorktrees() {
    content.replaceChildren(element("h2", "", "管理 worktree"));
    const items = state.snapshot?.worktrees ?? [];
    if (!items.length) content.append(element("p", "detail-note", "没有已登记的 worktree。"));
    for (const item of items) {
      const section = element("section", "worktree-entry");
      section.append(
        element("h3", "", item.branch),
        element("p", "worktree-path", item.path),
        element("p", "checkpoint-version", `${item.status} · ${item.commit.slice(0, 12)}`),
      );
      if (item.error) section.append(element("p", "dialog-error", item.error));
      const rowActions = element("div", "command-actions");
      const open = button(
        "打开",
        () => {
          tasks.run(client.command("worktree.open", { id: item.id }).then(() => dialog.close()));
        },
        "button primary",
      );
      open.disabled = !ready("worktree.open") || item.status !== "ready";
      const remove = button("删除 worktree", () => {
        const modal = createModalDialog({ title: "删除 worktree", container: dialog.parentElement ?? document.body });
        const confirmBtn = element("button", "button primary danger", "删除 worktree");
        confirmBtn.type = "submit";
        modal.insert(element("p", "", `确定删除 worktree ${item.path}？宿主将检查关联会话、进程及需要保留的修改。`));
        modal.actions.append(
          button("取消", () => modal.close()),
          confirmBtn,
        );
        modal.form.onsubmit = (event) => {
          event.preventDefault();
          modal.clearError();
          confirmBtn.disabled = true;
          tasks.run(
            client.command("worktree.delete", { id: item.id }).then(
              () => {
                modal.close();
                renderWorktrees();
              },
              (reason) => {
                modal.setError(reason, "删除失败。");
                confirmBtn.disabled = false;
              },
            ),
          );
        };
        modal.open();
      });
      remove.disabled = !ready("worktree.delete");
      rowActions.append(open, remove);
      section.append(rowActions);
      content.append(section);
    }
  }

  return {
    status,
    actions,
    dialog,
    fork(point: UiForkPoint) {
      forkPointId = point.id;
      show("fork");
      renderFork();
    },
    changes(runId: string) {
      viewChanges("run", runId);
    },
    jumpToReviewComment(comment: DiffLineComment) {
      diffState.highlightedLine = { filePath: comment.filePath, line: comment.startLine, side: comment.side };
      if (diff) {
        const idx = diff.files.findIndex((file) => file.path === comment.filePath);
        if (idx >= 0) diffState.selectedFile = idx;
        show("diff");
        renderCurrentDiff();
        return;
      }
      viewChanges("session");
    },
    update(next: UiClientState) {
      const previous = state.snapshot;
      state = next;
      if (
        previous &&
        (previous.hostId !== state.snapshot?.hostId || previous.selectedId !== state.snapshot?.selectedId)
      ) {
        if (dialog.open) dialog.close();
        mode = undefined;
        diff = undefined;
        forkPointId = undefined;
        diffState.disconnectObserver?.();
        diffState.disconnectObserver = undefined;
        diffState.patchScroll = undefined;
        diffState.activeCommentTarget = undefined;
        diffState.highlightedLine = undefined;
        error.textContent = "";
        content.replaceChildren();
      }
      const workspace = state.snapshot?.workspace;
      const hasWorktrees = state.snapshot?.worktrees !== undefined;
      const branchText = !workspace
        ? ""
        : workspace.status === "error"
          ? "Git 状态读取失败"
          : workspace.status === "initializing"
            ? "Git 尚未准备"
            : workspace.detached
              ? `detached HEAD · ${workspace.commit?.slice(0, 12) ?? "无 commit"}`
              : (workspace.branch ?? "Git 尚无 commit");
      status.hidden = !workspace;
      status.textContent = branchText;
      status.disabled = !hasWorktrees || state.connection !== "connected" || state.busy || state.selecting;
      status.title = [workspace?.error ?? workspace?.path, hasWorktrees ? "点击管理 worktree" : ""]
        .filter(Boolean)
        .join("\n");
      status.setAttribute(
        "aria-label",
        hasWorktrees ? `${branchText || "Git branch"}（点击管理 worktree）` : branchText || "当前 Git branch",
      );
      status.dataset.status = workspace?.status ?? "";
      actions.hidden = !workspace;
      changes.disabled = !ready("changes.view");
      if (state.diff !== diff) {
        diff = state.diff;
        const targetIndex = diffState.highlightedLine
          ? (diff?.files.findIndex((file) => file.path === diffState.highlightedLine?.filePath) ?? -1)
          : -1;
        diffState.selectedFile = targetIndex >= 0 ? targetIndex : 0;
        diffState.searchText = "";
        diffState.activeCommentTarget = undefined;
        if (diff) {
          show("diff");
          renderCurrentDiff();
        }
      }
      const nextSignature = JSON.stringify([
        state.busy,
        state.selecting,
        state.connection,
        state.snapshot?.forkPoints,
        state.snapshot?.worktrees,
        state.snapshot?.commands,
      ]);
      if (signature !== nextSignature) {
        signature = nextSignature;
        if (dialog.open && mode === "fork") renderFork();
        else if (dialog.open && mode === "worktrees") renderWorktrees();
        else if (dialog.open && mode === "diff" && diff) renderCurrentDiff();
      }
    },
    async dispose() {
      diffState.disconnectObserver?.();
      diffState.disconnectObserver = undefined;
      dialog.remove();
      await tasks.close();
    },
  };
}

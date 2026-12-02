import {
  GitWorkspaceConflictError,
  type GitCheckpoint,
  type ProjectGitWorkspace,
} from "@sortedyuan/may/application/git-workspace";
import { isSessionRunTerminalEvent, type SessionEvent } from "@sortedyuan/may/session";
import type { UiWorkspaceDiff } from "@sortedyuan/ui-client";
import { MaybeCodeUsageError } from "./errors.js";
import { GIT_CHECKPOINT_PREPARATION_FAILED } from "./git-request.js";

export async function readWorkspaceChanges(
  git: ProjectGitWorkspace | undefined,
  query: { readonly scope: UiWorkspaceDiff["scope"]; readonly runId?: string; readonly commit?: string },
  session: {
    readonly sessionId: string;
    readonly readHistory: () => Promise<readonly SessionEvent[]>;
    readonly checkpointForRun: (runId: string) => Promise<GitCheckpoint | undefined>;
  },
): Promise<UiWorkspaceDiff> {
  if (!git) throw new MaybeCodeUsageError("当前工作区已关闭 Git 管理。");

  const emptyDiff = {
    scope: query.scope,
    title:
      query.scope === "run" ? "本轮文件变化" : query.scope === "session" ? "Session 文件变化" : "当前工作区文件变化",
    ...(query.runId ? { runId: query.runId } : {}),
    uncommitted: false,
    files: [],
  } satisfies UiWorkspaceDiff;
  let from: string;
  let last: GitCheckpoint | undefined;
  if (query.scope === "run") {
    if (!query.runId?.trim()) throw new MaybeCodeUsageError("查看本轮文件变化需要提供运行 ID。");
    const history = (await session.readHistory()).filter((event) => "runId" in event && event.runId === query.runId);
    if (history.length === 0) throw new MaybeCodeUsageError("当前会话中找不到指定的运行。");
    last = await session.checkpointForRun(query.runId);
    if (!last) {
      if (!history.some(isSessionRunTerminalEvent)) throw new MaybeCodeUsageError("指定的运行尚未结束。");
      assertCheckpointPreparationSucceeded(history);
      return emptyDiff;
    }
    from = requireInitialCommit(last.fromCommit, last);
  } else if (query.scope === "session") {
    const checkpoints = await git.checkpoints(session.sessionId);
    const first = checkpoints[0];
    if (!first) {
      assertCheckpointPreparationSucceeded(await session.readHistory());
      return emptyDiff;
    }
    last = checkpoints.at(-1);
    from = requireInitialCommit(first.commit, first);
  } else {
    if (!git.repository) throw new MaybeCodeUsageError("当前工作区没有 Git 仓库。");
    from = requireInitialCommit(query.commit ?? (await git.status()).commit);
  }

  const to = last?.status === "uncommitted" || last?.status === "failed" ? undefined : last?.commit;
  const diff = await git.diff({ from, ...(to ? { to } : {}) }).catch((cause: unknown) => {
    throw new GitWorkspaceConflictError("无法比较文件版本。请检查 Git 版本和当前工作区状态。", { cause });
  });
  return {
    ...emptyDiff,
    from: diff.from,
    ...(diff.to ? { to: diff.to } : {}),
    uncommitted: !diff.to,
    files: diff.files.map((file) => ({
      path: file.path,
      ...(file.previousPath ? { previousPath: file.previousPath } : {}),
      status: file.status === "typechanged" || file.status === "unknown" ? "modified" : file.status,
      binary: file.binary,
      additions: file.insertions,
      deletions: file.deletions,
      patch: file.patch,
    })),
  };
}

function requireInitialCommit(commit: string | undefined, checkpoint?: GitCheckpoint): string {
  if (commit) return commit;
  if (checkpoint?.status === "failed") throw new MaybeCodeUsageError("Git 检查点保存失败，无法比较文件版本。");
  throw new MaybeCodeUsageError("没有可用于比较的起始 Git 提交。");
}

function assertCheckpointPreparationSucceeded(history: readonly SessionEvent[]): void {
  if (
    history.some((event) => event.type === "run.failed" && event.error.message === GIT_CHECKPOINT_PREPARATION_FAILED)
  ) {
    throw new MaybeCodeUsageError("Git 检查点准备失败，无法查看文件变化。");
  }
}

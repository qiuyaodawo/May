import { randomUUID } from "node:crypto";
import {
  GitCheckpointError,
  type GitCheckpoint,
  type GitRestorePreview,
  type ProjectGitWorkspace,
} from "@sortedyuan/git-workspace";
import type { SessionSummary } from "@sortedyuan/may/session";
import type { UiCheckpoint, UiForkPoint, UiWorkspaceDiff, UiWorkspaceGit, UiWorktree } from "@sortedyuan/ui-client";
import type { MaybeCodeEvent } from "./events.js";
import { workspaceForkPoints } from "./session-navigation.js";
import { readWorkspaceChanges } from "./workspace-changes.js";
import type { BaseWorkspace, WorkspaceState } from "./workspace-state.js";

interface WorkspaceGitOperations {
  readonly listSessions: () => Promise<readonly SessionSummary[]>;
  readonly resumeSession: (id: string) => Promise<void>;
  readonly connectMcpEvents: () => void;
  readonly push: (event: MaybeCodeEvent) => void;
}

export class MaybeCodeWorkspaceGit {
  private readonly restorePreviews = new Map<string, { sessionId: string; preview: GitRestorePreview }>();
  private trackedWorktree: { git: ProjectGitWorkspace; id: string } | undefined;

  constructor(
    private readonly state: WorkspaceState,
    private readonly manager: BaseWorkspace,
    private readonly operations: WorkspaceGitOperations,
  ) {}

  private get git(): ProjectGitWorkspace | undefined {
    return this.state.git.get(this.manager.workspace);
  }

  async getWorkspaceGit(): Promise<UiWorkspaceGit> {
    const path = this.manager.workspace;
    const git = this.git;
    if (!git) return { path, status: "disabled", autoCommit: false };
    try {
      const status = await git.summary();
      return {
        path,
        status:
          status.state === "unborn" || (status.state === "unmanaged" && status.autoCommit && !status.readOnly)
            ? "initializing"
            : status.state === "unmanaged"
              ? "disabled"
              : "ready",
        autoCommit: status.autoCommit && !status.readOnly,
        detached: status.detached,
        ...(status.branch ? { branch: status.branch } : {}),
        ...(status.commit ? { commit: status.commit } : {}),
      };
    } catch (error) {
      return {
        path,
        status: "error",
        autoCommit: git.autoCommit,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  getForkPoints(sessionId?: string): Promise<readonly UiForkPoint[]> {
    return workspaceForkPoints(this.manager, () => this.git, this.operations.listSessions, sessionId);
  }

  async forkSession(pointId: string, mode: "current" | "worktree"): Promise<string> {
    const point = (await this.getForkPoints()).find((item) => item.id === pointId);
    if (!point?.available) throw new Error(point?.reason ?? "Session history position is unavailable");
    const positionSeq = Number(point.id.slice(point.sessionId.length + 1));
    const git = this.git;
    const checkpoint = await this.checkpointForRun(point.sessionId, point.runId);
    const sourceWorkspace = (await this.operations.listSessions()).find(
      (session) => session.id === point.sessionId,
    )?.workspace;
    if (!sourceWorkspace) throw new Error("Source Session workspace is unavailable");
    const worktree = await this.createForkWorktree(mode, git, checkpoint, point, positionSeq);
    let sessionId: string;
    try {
      sessionId = await this.manager.forkSession(point.sessionId, positionSeq, {
        ...(worktree ? { workspace: worktree.tree.workspace } : {}),
        metadata: {
          workspaceFork: {
            mode,
            sourceWorkspace,
            sourceCommit: point.commit ?? null,
            ...(worktree ? { worktreeId: worktree.tree.id } : { currentFiles: true }),
          },
        },
      });
      if (worktree) await worktree.git.attachWorktreeSession(worktree.tree.id, sessionId);
      await this.syncWorktreeProcess();
    } catch (error) {
      if (worktree) await worktree.git.failWorktree(worktree.tree.id, error);
      throw error;
    }
    this.operations.connectMcpEvents();
    return sessionId;
  }

  private async createForkWorktree(
    mode: "current" | "worktree",
    git: ProjectGitWorkspace | undefined,
    checkpoint: GitCheckpoint | undefined,
    point: UiForkPoint,
    positionSeq: number,
  ) {
    if (mode === "current") return undefined;
    if (!git || !checkpoint?.commit || !point.worktreeAvailable)
      throw new Error("Selected reply has no complete Git checkpoint");
    const tree = await git.createWorktree({
      sessionId: point.sessionId,
      historyPosition: positionSeq,
      checkpointId: checkpoint.id,
    });
    return { git, tree };
  }

  async getCheckpoints(sessionId: string): Promise<readonly UiCheckpoint[]> {
    const points = await this.getForkPoints(sessionId);
    const checkpoints = [...((await this.git?.checkpoints()) ?? [])].reverse();
    const sourceIds = [sessionId];
    let source = sessionId;
    while (true) {
      const created = (await this.manager.readSessionHistory(source))[0];
      if (created?.type !== "session.created" || !created.fork) break;
      source = created.fork.sessionId;
      if (sourceIds.includes(source)) throw new Error("Session branch lineage contains a cycle");
      sourceIds.push(source);
      if (!(await this.operations.listSessions()).some((session) => session.id === source)) break;
    }
    return points.map((point) => {
      let checkpoint: GitCheckpoint | undefined;
      for (const sourceId of sourceIds) {
        checkpoint = checkpoints.find(
          (item) => item.sessionId === sourceId && (item.runId === point.runId || item.runIds?.includes(point.runId)),
        );
        if (checkpoint) break;
      }
      return {
        runId: point.runId,
        pointId: point.id,
        ...(checkpoint?.fromCommit ? { startCommit: checkpoint.fromCommit } : {}),
        ...(checkpoint?.commit ? { endCommit: checkpoint.commit } : {}),
        ...(checkpoint?.branch ? { branch: checkpoint.branch } : {}),
        status:
          checkpoint?.status === "failed"
            ? "failed"
            : !checkpoint || checkpoint.status === "uncommitted"
              ? "unavailable"
              : "saved",
        ...(checkpoint?.error ? { error: checkpoint.error } : {}),
      };
    });
  }

  private async checkpointForRun(sessionId: string, runId: string): Promise<GitCheckpoint | undefined> {
    const git = this.git;
    if (!git) return undefined;
    const seen = new Set<string>();
    while (!seen.has(sessionId)) {
      seen.add(sessionId);
      const checkpoint = await git.checkpointByRun(sessionId, runId);
      if (checkpoint) return checkpoint;
      if (seen.size > 1 && !(await this.operations.listSessions()).some((session) => session.id === sessionId))
        return undefined;
      const created = (await this.manager.readSessionHistory(sessionId))[0];
      if (created?.type !== "session.created" || !created.fork) return undefined;
      sessionId = created.fork.sessionId;
    }
    throw new Error("Session branch lineage contains a cycle");
  }

  async getWorktrees(): Promise<readonly UiWorktree[]> {
    return ((await this.git?.listWorktrees()) ?? [])
      .filter((tree) => tree.status !== "deleted")
      .map((tree) => ({
        id: tree.id,
        path: tree.workspace,
        branch: tree.branch,
        sourceSessionId: tree.sourceSessionId,
        pointId: `${tree.sourceSessionId}:${tree.historyPosition}`,
        commit: tree.commit,
        sessionIds: tree.sessions,
        status: tree.status === "failed" ? "error" : tree.status === "creating" ? "creating" : "ready",
        ...(tree.error ? { error: tree.error } : {}),
      }));
  }

  async openWorktree(id: string): Promise<void> {
    const tree = (await this.getWorktrees()).find((item) => item.id === id);
    if (!tree || tree.status !== "ready") throw new Error("Managed worktree is unavailable");
    const session = (await this.operations.listSessions()).find((item) => tree.sessionIds.includes(item.id));
    if (!session) throw new Error("Worktree has no available Session");
    await this.operations.resumeSession(session.id);
  }

  async deleteWorktree(id: string): Promise<void> {
    const git = this.requireGit();
    const tree = (await git.listWorktrees()).find((item) => item.id === id);
    if (!tree) throw new Error("Managed worktree is unavailable");
    if (tree.workspace === this.manager.workspace)
      throw new Error("Switch to another workspace before deleting this worktree");
    for (const sessionId of tree.sessions) {
      if ((await this.operations.listSessions()).some((session) => session.id === sessionId))
        throw new Error("Delete or move associated Sessions before deleting this worktree");
      await git.attachWorktreeSession(id, sessionId, false);
    }
    await this.state.options.releaseWorkspace?.(tree.workspace);
    this.state.git.delete(tree.workspace);
    await git.deleteWorktree(id);
  }

  async detachSession(sessionId: string): Promise<void> {
    const git = this.git;
    if (!git) return;
    for (const tree of await git.listWorktrees()) {
      if (tree.sessions.includes(sessionId)) await git.attachWorktreeSession(tree.id, sessionId, false);
    }
  }

  getChanges(query: {
    readonly scope: "run" | "session" | "workspace";
    readonly runId?: string;
    readonly commit?: string;
  }): Promise<UiWorkspaceDiff> {
    const sessionId = this.manager.sessionId;
    return readWorkspaceChanges(this.git, query, {
      sessionId,
      readHistory: () => this.manager.readSessionHistory(sessionId),
      checkpointForRun: (runId) => this.checkpointForRun(sessionId, runId),
    });
  }

  async previewRestore(runId: string, paths: readonly string[]): Promise<{ previewId: string; diff: UiWorkspaceDiff }> {
    const git = this.requireGit();
    if (git.readOnly) throw new Error("File restoration is disabled in a read-only workspace");
    const checkpoint = await this.checkpointForRun(this.manager.sessionId, runId);
    if (!checkpoint) throw new Error("Run has no Git checkpoint");
    const preview = await git.previewRestore({ checkpointId: checkpoint.id, paths });
    const previewId = randomUUID();
    this.restorePreviews.clear();
    this.restorePreviews.set(previewId, { sessionId: this.manager.sessionId, preview });
    return {
      previewId,
      diff: {
        scope: "run",
        runId,
        title: "文件恢复预览",
        to: preview.commit,
        uncommitted: true,
        restorePreviewId: previewId,
        files: preview.files.map((file) => ({
          path: file.path,
          status:
            file.targetMode === undefined ? "deleted" : file.beforeFingerprint === undefined ? "added" : "modified",
          binary: file.binary,
          additions: 0,
          deletions: 0,
          patch: file.patch,
        })),
      },
    };
  }

  async restoreFiles(previewId: string): Promise<void> {
    const saved = this.restorePreviews.get(previewId);
    if (!saved || saved.sessionId !== this.manager.sessionId || saved.preview.workspace !== this.manager.workspace)
      throw new Error("File restore preview is no longer available");
    try {
      const checkpoint = await this.requireGit().restore(saved.preview, {
        sessionId: this.manager.sessionId,
        commitMessage: "Restore selected files from a session checkpoint",
      });
      this.restorePreviews.delete(previewId);
      this.operations.push({ type: "workspace.git.changed", checkpoint });
    } catch (error) {
      if (error instanceof GitCheckpointError)
        this.operations.push({ type: "workspace.git.changed", checkpoint: error.checkpoint });
      throw error;
    }
  }

  private requireGit(): ProjectGitWorkspace {
    const git = this.git;
    if (!git) throw new Error("Git workspace management is disabled");
    return git;
  }

  async syncWorktreeProcess(): Promise<void> {
    const git = this.state.git.get(this.state.rootWorkspace);
    if (!git || git.readOnly) return;
    const tree = (await git.listWorktrees()).find(
      (item) => item.workspace === this.manager.workspace && item.status === "ready",
    );
    if (this.trackedWorktree && this.trackedWorktree.id !== tree?.id) await this.releaseWorktreeProcess();
    if (tree) {
      this.trackedWorktree = { git, id: tree.id };
      await git.attachWorktreeSession(tree.id, this.manager.sessionId);
      await git.trackWorktreeProcess(tree.id, process.pid);
    }
  }

  async releaseWorktreeProcess(): Promise<void> {
    const tracked = this.trackedWorktree;
    if (!tracked) return;
    await tracked.git.trackWorktreeProcess(tracked.id, process.pid, false);
    this.trackedWorktree = undefined;
  }
}

import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import type { SimpleGit } from "simple-git";
import { hasErrorCode } from "@sortedyuan/may/storage";
import type { GitRecordStore } from "./git-record-store.js";
import { createGit, exists, isWithin, samePath } from "./git-repo.js";
import { GitWorkspaceConflictError, type GitCheckpoint, type ManagedGitWorktree } from "./git-workspace-types.js";

interface GitWorktreeOptions {
  readonly worktreesRoot: string;
  readonly workspace: string;
  readonly git: SimpleGit;
  readonly projectId: string;
  readonly commonDirectory: string;
  readonly records: GitRecordStore;
  requireRepository(): string;
  assertWritable(): void;
  assertIdentity(): Promise<void>;
  checkpoint(id: string): Promise<GitCheckpoint>;
  resolveCommit(value: string): Promise<string>;
}

export class GitWorktrees {
  constructor(private readonly options: GitWorktreeOptions) {}

  private get worktreesRoot(): string {
    return this.options.worktreesRoot;
  }

  private get commonDirectory(): string {
    return this.options.commonDirectory;
  }

  private get workspace(): string {
    return this.options.workspace;
  }

  private get git(): SimpleGit {
    return this.options.git;
  }

  private get projectId(): string {
    return this.options.projectId;
  }

  private get records(): GitRecordStore {
    return this.options.records;
  }

  private assertWritable(): void {
    this.options.assertWritable();
  }

  private assertIdentity(): Promise<void> {
    return this.options.assertIdentity();
  }

  private checkpoint(id: string): Promise<GitCheckpoint> {
    return this.options.checkpoint(id);
  }

  private resolveCommit(value: string): Promise<string> {
    return this.options.resolveCommit(value);
  }

  private acquireLock(scope: string): Promise<{ close(): Promise<void> }> {
    return this.records.acquireLock(scope);
  }

  private writeRecord(kind: string, id: string, value: ManagedGitWorktree): Promise<void> {
    return this.records.writeRecord(kind, id, value);
  }

  private readRecords<T>(kind: string): Promise<T[]> {
    return this.records.readRecords<T>(kind);
  }

  async createWorktree(options: {
    readonly sessionId: string;
    readonly historyPosition: number | string;
    readonly checkpointId: string;
  }): Promise<ManagedGitWorktree> {
    this.assertWritable();
    const repository = this.options.requireRepository();
    await this.assertIdentity();
    const lock = await this.acquireLock("worktrees");
    try {
      const checkpoint = await this.checkpoint(options.checkpointId);
      if (checkpoint.commit === undefined || checkpoint.status === "failed" || checkpoint.status === "uncommitted") {
        throw new Error("Selected checkpoint has no complete file version");
      }
      const commit = await this.resolveCommit(checkpoint.commit);
      const id = randomUUID();
      const path = join(this.worktreesRoot, this.projectId, id);
      const branch = `may/session-${id}`;
      const workspace = join(path, relative(repository, this.workspace));
      const record: ManagedGitWorktree = {
        id,
        projectId: this.projectId,
        repository,
        sourceWorkspace: this.workspace,
        sourceSessionId: options.sessionId,
        historyPosition: options.historyPosition,
        checkpointId: options.checkpointId,
        commit,
        path,
        workspace,
        branch,
        sessions: [],
        processes: [],
        status: "creating",
        createdAt: Date.now(),
      };
      await mkdir(join(this.worktreesRoot, this.projectId), { recursive: true });
      if (await exists(path)) throw new Error("Worktree directory already exists");
      await this.writeRecord("worktrees", id, record);
      try {
        await this.git.raw(["worktree", "add", "--no-guess-remote", "-b", branch, path, commit]);
        const created = createGit({ baseDir: path, maxConcurrentProcesses: 1 });
        if (
          (await created.revparse(["--verify", "HEAD"])).trim() !== commit ||
          (await created.status()).current !== branch
        ) {
          throw new Error("Git worktree did not create the selected branch and file version");
        }
        if (!(await exists(workspace))) throw new Error("Selected checkpoint does not contain the project directory");
        const value = { ...record, status: "ready" as const };
        await this.writeRecord("worktrees", id, value);
        return value;
      } catch (error) {
        await this.writeRecord("worktrees", id, { ...record, status: "failed", error: errorMessage(error) });
        throw error;
      }
    } finally {
      await lock.close();
    }
  }

  async listWorktrees(): Promise<readonly ManagedGitWorktree[]> {
    return (await this.readRecords<ManagedGitWorktree>("worktrees"))
      .filter((value) => value.status !== "deleted")
      .sort((left, right) => left.createdAt - right.createdAt);
  }

  async attachWorktreeSession(id: string, sessionId: string, attached = true): Promise<ManagedGitWorktree> {
    return this.updateWorktree(id, (record) => ({
      ...record,
      sessions: attached
        ? [...new Set([...record.sessions, sessionId])]
        : record.sessions.filter((value) => value !== sessionId),
    }));
  }

  async trackWorktreeProcess(id: string, pid: number, attached = true): Promise<ManagedGitWorktree> {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Worktree process PID is invalid");
    return this.updateWorktree(id, (record) => ({
      ...record,
      processes: attached
        ? [...new Set([...record.processes, pid])]
        : record.processes.filter((value) => value !== pid),
    }));
  }

  async failWorktree(id: string, error: unknown): Promise<ManagedGitWorktree> {
    return this.updateWorktree(id, (record) => ({ ...record, status: "failed", error: errorMessage(error) }));
  }

  async deleteWorktree(id: string): Promise<void> {
    this.assertWritable();
    await this.assertIdentity();
    const lock = await this.acquireLock("worktrees");
    try {
      const record = await this.worktree(id);
      const target = resolve(record.path);
      const expected = resolve(this.worktreesRoot, this.projectId, id);
      if (!samePath(target, expected) || !isWithin(resolve(this.worktreesRoot, this.projectId), target))
        throw new Error("Worktree path is outside its managed directory");
      if (record.status !== "ready" && record.status !== "failed")
        throw new Error("Only a ready or failed registered worktree can be deleted");
      if (record.sessions.length > 0) throw new GitWorkspaceConflictError("Worktree still has associated sessions");
      for (const pid of record.processes)
        if (processAlive(pid)) throw new GitWorkspaceConflictError("Worktree still has running processes");
      if (!(await exists(target))) {
        const branches = await this.git.branchLocal();
        if (branches.all.includes(record.branch))
          throw new Error("Missing worktree still has a Git branch to preserve");
        await this.writeRecord("worktrees", id, { ...record, status: "deleted" });
        return;
      }
      if ((await lstat(target)).isSymbolicLink()) throw new Error("Worktree path has been replaced by a symbolic link");
      const actualTarget = await realpath(target);
      const actualParent = await realpath(resolve(this.worktreesRoot, this.projectId));
      if (!isWithin(actualParent, actualTarget) || samePath(actualTarget, actualParent))
        throw new Error("Resolved worktree path is outside its managed directory");
      const git = createGit({ baseDir: target, maxConcurrentProcesses: 1 });
      if ((await realpath((await git.revparse(["--show-toplevel"])).trim())) !== actualTarget)
        throw new Error("Registered worktree identity has changed");
      const actualCommon = await realpath(resolve(target, (await git.revparse(["--git-common-dir"])).trim()));
      if (actualCommon !== this.commonDirectory) throw new Error("Registered worktree repository has changed");
      if (!(await git.status(["--untracked-files=all", "--ignored"])).isClean())
        throw new GitWorkspaceConflictError("Worktree has file changes or ignored files to preserve");
      const current = (await git.status()).current;
      if (current !== record.branch) throw new Error("Registered worktree branch has changed");
      const sourceWorkspace = await realpath(record.sourceWorkspace);
      if (sourceWorkspace !== record.sourceWorkspace || !isWithin(record.repository, sourceWorkspace)) {
        throw new GitWorkspaceConflictError("Registered source workspace identity has changed");
      }
      const source = createGit({ baseDir: sourceWorkspace, maxConcurrentProcesses: 1 });
      const sourceRoot = await realpath((await source.revparse(["--show-toplevel"])).trim());
      const sourceCommon = await realpath(
        resolve(sourceWorkspace, (await source.revparse(["--git-common-dir"])).trim()),
      );
      if (sourceRoot !== record.repository || sourceCommon !== this.commonDirectory) {
        throw new GitWorkspaceConflictError("Registered source repository identity has changed");
      }
      const sourceHead = (await source.revparse(["--verify", "HEAD^{commit}"])).trim();
      const branchHead = await git.revparse(["--verify", "HEAD"]);
      const base = (await this.git.raw(["merge-base", sourceHead, branchHead.trim()])).trim();
      if (base !== branchHead.trim())
        throw new GitWorkspaceConflictError("Worktree contains commits not included in the source workspace");
      await this.git.raw(["worktree", "remove", target]);
      if (await exists(target)) throw new Error("Git worktree directory removal did not complete");
      await this.git.deleteLocalBranch(record.branch, false);
      await this.writeRecord("worktrees", id, { ...record, status: "deleted" });
    } finally {
      await lock.close();
    }
  }

  private async updateWorktree(
    id: string,
    update: (record: ManagedGitWorktree) => ManagedGitWorktree,
  ): Promise<ManagedGitWorktree> {
    this.assertWritable();
    const lock = await this.acquireLock("worktrees");
    try {
      const record = await this.worktree(id);
      if (record.status !== "ready") throw new Error("Worktree is unavailable");
      const value = update(record);
      await this.writeRecord("worktrees", id, value);
      return value;
    } finally {
      await lock.close();
    }
  }

  private async worktree(id: string): Promise<ManagedGitWorktree> {
    const value = await this.records.readRecord<ManagedGitWorktree>("worktrees", id);
    if (!value || value.projectId !== this.projectId || value.id !== id)
      throw new Error("Worktree is not registered for this project");
    return value;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (hasErrorCode(error, "ESRCH")) return false;
    throw error;
  }
}

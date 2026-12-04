import { homedir } from "node:os";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { SimpleGit, StatusResult } from "simple-git";
import { omitUndefined } from "@sortedyuan/may/core";
import { canonicalizePath } from "@sortedyuan/may/storage";
import { readGitDiff } from "./git-diff.js";
import { applyGitRestore, prepareGitRestore } from "./git-restore.js";
import {
  createGit,
  digest,
  exists,
  isGitMetadataPath,
  isWithin,
  readHead,
  repositoryIdentity,
  resolveCommit,
  samePath,
  type GitRepositoryFiles,
} from "./git-repo.js";
import { GitRecordStore } from "./git-record-store.js";
import { GitWorktrees } from "./git-worktrees.js";
import { GitCheckpoints } from "./git-checkpoints.js";

import {
  type GitCheckpoint,
  type GitRestoreOptions,
  type GitRestorePreview,
  type GitRoundLease,
  type GitRoundOptions,
  type GitWorkspaceDiff,
  type GitWorkspaceStatus,
  type ManagedGitWorktree,
  type ProjectGitWorkspaceOptions,
} from "./git-workspace-types.js";

export {
  GitCheckpointError,
  GitWorkspaceConflictError,
  type GitCheckpoint,
  type GitCommitRequest,
  type GitDiffFile,
  type GitRestoreFile,
  type GitRestoreOptions,
  type GitRestorePreview,
  type GitRoundCompletion,
  type GitRoundLease,
  type GitRoundOptions,
  type GitWorkspaceDiff,
  type GitWorkspaceStatus,
  type ManagedGitWorktree,
  type ProjectGitWorkspaceOptions,
} from "./git-workspace-types.js";

/** 项目文件版本、checkpoint 和登记的 worktree 使用相同的 Git 仓库。
 * @experimental
 */
export class ProjectGitWorkspace {
  readonly workspace: string;
  private repositoryPath: string | undefined;
  private projectIdentity: string;
  get repository(): string | undefined {
    return this.repositoryPath;
  }
  get projectId(): string {
    return this.projectIdentity;
  }
  readonly autoCommit: boolean;
  readonly readOnly: boolean;
  private git: SimpleGit;
  private reader: SimpleGit;
  private directory: string;
  private readonly worktreesRoot: string;
  private readonly options: ProjectGitWorkspaceOptions;
  private commonDirectory: string;
  private readonly records: GitRecordStore;
  private readonly checkpointStore: GitCheckpoints;
  private readonly managedWorktrees: GitWorktrees;
  private initialization: Promise<void> | undefined;

  private constructor(
    options: ProjectGitWorkspaceOptions,
    workspace: string,
    repository: string | undefined,
    commonDirectory: string,
    directory: string,
    worktreesRoot: string,
  ) {
    this.options = options;
    this.commonDirectory = commonDirectory;
    this.workspace = workspace;
    this.repositoryPath = repository;
    this.autoCommit = options.autoCommit !== false;
    this.readOnly = options.readOnly === true;
    this.projectIdentity = digest(commonDirectory);
    this.git = createGit({
      baseDir: repository ?? workspace,
      maxConcurrentProcesses: 1,
      trimmed: true,
      config: ["core.quotepath=false"],
      allowEnvironment: ["GIT_CEILING_DIRECTORIES"],
    });
    this.reader = createGit({
      baseDir: repository ?? workspace,
      binary: ["git", "--no-optional-locks"],
      maxConcurrentProcesses: 1,
      trimmed: true,
      config: ["core.quotepath=false"],
      allowEnvironment: ["GIT_CEILING_DIRECTORIES"],
    });
    this.directory = directory;
    this.worktreesRoot = worktreesRoot;
    this.records = new GitRecordStore(
      () => this.directory,
      () => digest(this.repository ?? this.workspace),
      this.readOnly,
    );
    const owner = this;
    this.checkpointStore = new GitCheckpoints({
      workspace,
      autoCommit: this.autoCommit,
      readOnly: this.readOnly,
      authorizeCommit: (request) => {
        const authorize = options.authorizeCommit;
        return authorize === undefined ? true : authorize.call(options, request);
      },
      records: this.records,
      get git() {
        return owner.git;
      },
      initialize: () => this.initialize(),
      requireRepository: () => this.requireRepository(),
      assertWritable: () => this.assertWritable(),
      assertOperational: (status) => this.assertOperational(status),
      inspectStatus: () => this.inspectStatus(),
      status: () => this.status(),
      resolveCommit: (value) => this.resolveCommit(value),
      commitPaths: (status) => this.commitPaths(status),
    });
    this.managedWorktrees = new GitWorktrees({
      worktreesRoot,
      workspace,
      records: this.records,
      get projectId() {
        return owner.projectId;
      },
      get git() {
        return owner.git;
      },
      get commonDirectory() {
        return owner.commonDirectory;
      },
      requireRepository: () => this.requireRepository(),
      assertIdentity: () => this.assertIdentity(),
      assertWritable: () => this.assertWritable(),
      checkpoint: (id) => this.checkpoint(id),
      resolveCommit: (value) => this.resolveCommit(value),
    });
    if (
      repository !== undefined &&
      (isWithin(repository, this.directory) || isWithin(repository, this.worktreesRoot))
    ) {
      throw new Error("Git checkpoint records and managed worktrees must be stored outside the source repository");
    }
  }

  static async open(options: ProjectGitWorkspaceOptions): Promise<ProjectGitWorkspace> {
    const workspace = await realpath(resolve(options.workspace));
    if (!(await lstat(workspace)).isDirectory()) throw new Error("Git workspace must be a directory");
    const git = createGit({
      baseDir: workspace,
      maxConcurrentProcesses: 1,
      allowEnvironment: ["GIT_CEILING_DIRECTORIES"],
    });
    const version = await git.version();
    if (!version.installed) throw new Error("Git is unavailable");
    if (version.major < 2 || (version.major === 2 && version.minor < 36))
      throw new Error("Git 2.36 or newer is required");
    let managed = await git.checkIsRepo();
    if (!managed && options.autoCommit !== false && options.readOnly !== true && !options.deferInitialization) {
      await git.init();
      managed = true;
    }
    const identity = managed ? await repositoryIdentity(git, workspace) : undefined;
    const repository = identity?.repository;
    const commonDirectory = identity?.commonDirectory ?? workspace;
    const dataRoot = await canonicalizePath(
      resolve(options.dataRoot ?? join(homedir(), ".may", "git-workspaces")),
      "Git checkpoint storage",
    );
    const directory = join(dataRoot, digest(commonDirectory));
    const worktreesRoot = await canonicalizePath(
      resolve(options.worktreesRoot ?? join(homedir(), ".may", "worktrees")),
      "Git worktrees storage",
    );
    const value = new ProjectGitWorkspace(options, workspace, repository, commonDirectory, directory, worktreesRoot);
    if (!value.readOnly && !options.deferInitialization) await mkdir(value.directory, { recursive: true });
    return value;
  }

  async status(): Promise<GitWorkspaceStatus> {
    return (await this.inspectStatus()).state;
  }

  /** 只读取仓库身份与 HEAD，供界面定时刷新使用。 */
  async summary(): Promise<Omit<GitWorkspaceStatus, "dirty">> {
    const base = {
      workspace: this.workspace,
      projectId: this.projectId,
      autoCommit: this.autoCommit,
      readOnly: this.readOnly,
    };
    if (!this.repository) {
      if (await this.reader.checkIsRepo())
        throw new Error("Workspace Git repository identity changed; reopen the workspace");
      return { ...base, state: "unmanaged", detached: false };
    }
    await this.assertIdentity();
    const head = await this.reader.raw(["rev-parse", "--revs-only", "HEAD"]);
    const branch = (await this.reader.raw(["branch", "--show-current"])).trim();
    return {
      ...base,
      repository: this.repository,
      state: head.trim() ? "ready" : "unborn",
      detached: !branch,
      ...(branch ? { branch } : {}),
      ...(head.trim() ? { commit: head.trim() } : {}),
    };
  }

  private initialize(): Promise<void> {
    if (this.initialization) return this.initialization;
    const operation = (async () => {
      if (!this.options.deferInitialization) return;
      if (this.repository) await this.assertIdentity();
      const initialized = await ProjectGitWorkspace.open({ ...this.options, deferInitialization: false });
      this.repositoryPath = initialized.repository;
      this.projectIdentity = initialized.projectId;
      this.commonDirectory = initialized.commonDirectory;
      this.directory = initialized.directory;
      this.git = initialized.git;
      this.reader = initialized.reader;
    })();
    this.initialization = operation;
    void operation.catch(() => {
      if (this.initialization === operation) this.initialization = undefined;
    });
    return operation;
  }

  private async inspectStatus(): Promise<{ readonly state: GitWorkspaceStatus; readonly files?: StatusResult }> {
    if (this.repository === undefined) {
      if (await this.reader.checkIsRepo())
        throw new Error("Workspace Git repository identity changed; reopen the workspace");
      return {
        state: {
          workspace: this.workspace,
          projectId: this.projectId,
          autoCommit: this.autoCommit,
          readOnly: this.readOnly,
          state: "unmanaged",
          detached: false,
          dirty: false,
        },
      };
    }
    await this.assertIdentity();
    const status = await this.reader.status(["--untracked-files=all"]);
    const commit = await readHead(this.reader, status);
    return {
      files: status,
      state: {
        workspace: this.workspace,
        repository: this.repository,
        projectId: this.projectId,
        autoCommit: this.autoCommit,
        readOnly: this.readOnly,
        state: commit === undefined ? "unborn" : "ready",
        ...omitUndefined({ branch: status.detached || !status.current ? undefined : status.current, commit }),
        detached: status.detached,
        dirty: !status.isClean(),
      },
    };
  }

  async prepare(sessionId: string): Promise<GitCheckpoint> {
    return this.checkpointStore.prepare(sessionId);
  }

  async beginRound(options: GitRoundOptions): Promise<GitRoundLease> {
    return this.checkpointStore.beginRound(options);
  }

  async checkpoints(sessionId?: string): Promise<readonly GitCheckpoint[]> {
    return this.checkpointStore.checkpoints(sessionId);
  }

  async bindCheckpoint(id: string, historyPosition: number | string): Promise<GitCheckpoint> {
    return this.checkpointStore.bindCheckpoint(id, historyPosition);
  }

  async checkpointByRun(sessionId: string, runId: string): Promise<GitCheckpoint | undefined> {
    return this.checkpointStore.checkpointByRun(sessionId, runId);
  }

  async checkpoint(id: string): Promise<GitCheckpoint> {
    return this.checkpointStore.checkpoint(id);
  }

  async diff(options: {
    readonly from: string;
    readonly to?: string;
    readonly file?: string;
  }): Promise<GitWorkspaceDiff> {
    await this.assertIdentity();
    return readGitDiff(this.repositoryFiles(), options);
  }

  private repositoryFiles(): GitRepositoryFiles {
    return {
      repository: this.requireRepository(),
      reader: this.reader,
      resolveCommit: (value) => this.resolveCommit(value),
      relativeFile: (value) => this.relativeFile(value),
      excluded: (path) => this.excluded(path),
      assertFileParents: (path) => this.assertFileParents(path),
    };
  }

  async previewRestore(options: {
    readonly checkpointId: string;
    readonly paths: readonly string[];
  }): Promise<GitRestorePreview> {
    return this.prepareRestore(options.checkpointId, options.paths);
  }

  private async prepareRestore(checkpointId: string, paths: readonly string[]) {
    await this.assertIdentity();
    const checkpoint = await this.checkpoint(checkpointId);
    return prepareGitRestore(this.repositoryFiles(), this.workspace, checkpoint, paths);
  }

  async restore(preview: GitRestorePreview): Promise<readonly string[]>;
  async restore(preview: GitRestorePreview, options: GitRestoreOptions): Promise<GitCheckpoint>;
  async restore(preview: GitRestorePreview, options?: GitRestoreOptions): Promise<readonly string[] | GitCheckpoint> {
    this.assertWritable();
    this.requireRepository();
    if (preview.workspace !== this.workspace) throw new Error("File restoration preview belongs to another workspace");
    const lock = await this.acquireLock();
    try {
      await this.checkpointStore.recoverIntent();
      await this.assertOperational();
      const fromCommit = (await this.status()).commit;
      const expected = await this.prepareRestore(
        preview.checkpointId,
        preview.files.map((file) => file.path),
      );
      const changed = await applyGitRestore(this.repositoryFiles(), expected, preview);
      return options === undefined
        ? changed
        : await this.checkpointStore.saveCheckpoint(
            options,
            fromCommit,
            options.commitMessage ?? "Restore selected checkpoint files",
            false,
            "completed",
          );
    } finally {
      await lock.close();
    }
  }

  async createWorktree(options: {
    readonly sessionId: string;
    readonly historyPosition: number | string;
    readonly checkpointId: string;
  }): Promise<ManagedGitWorktree> {
    return this.managedWorktrees.createWorktree(options);
  }

  async listWorktrees(): Promise<readonly ManagedGitWorktree[]> {
    return this.managedWorktrees.listWorktrees();
  }

  async attachWorktreeSession(id: string, sessionId: string, attached = true): Promise<ManagedGitWorktree> {
    return this.managedWorktrees.attachWorktreeSession(id, sessionId, attached);
  }

  async trackWorktreeProcess(id: string, pid: number, attached = true): Promise<ManagedGitWorktree> {
    return this.managedWorktrees.trackWorktreeProcess(id, pid, attached);
  }

  async failWorktree(id: string, error: unknown): Promise<ManagedGitWorktree> {
    return this.managedWorktrees.failWorktree(id, error);
  }

  async deleteWorktree(id: string): Promise<void> {
    return this.managedWorktrees.deleteWorktree(id);
  }

  private async commitPaths(status: StatusResult): Promise<string[]> {
    const repository = this.requireRepository();
    const paths = new Set<string>();
    for (const path of status.not_added) {
      if (status.staged.includes(path)) throw new Error(`Staged and working content differ for ${path}`);
    }
    for (const file of status.files) {
      if (file.index !== " " && file.index !== "?" && file.working_dir !== " " && file.working_dir !== "?") {
        throw new Error(`Staged and working content differ for ${file.path}`);
      }
      for (const path of [file.path, ...(file.from === undefined ? [] : [file.from])]) {
        if (this.excluded(path)) {
          if (file.index !== " " && file.index !== "?") throw new Error(`Excluded file is staged: ${path}`);
          continue;
        }
        const absolute = resolve(repository, path);
        if (!isWithin(repository, absolute)) throw new Error("Git path is outside the repository");
        if ((await exists(absolute)) && (await lstat(absolute)).isDirectory()) {
          if (await exists(join(absolute, ".git")))
            throw new Error(`Nested Git repository requires separate management: ${path}`);
        }
        paths.add(path);
      }
    }
    return [...paths];
  }

  private excluded(path: string): boolean {
    const normalized = path.replaceAll("\\", "/");
    const name = normalized.slice(normalized.lastIndexOf("/") + 1).toLowerCase();
    if ((name === ".env" || name.startsWith(".env.")) && name !== ".env.example") return true;
    if (
      ["credentials.json", "id_rsa", "id_ed25519", "id_ecdsa", "secrets.json", "secrets.yaml", "secrets.yml"].includes(
        name,
      )
    )
      return true;
    if (/\.(?:pem|p12|pfx|key)$/iu.test(name)) return true;
    const fold = process.platform === "win32" || process.platform === "darwin";
    const candidate = fold ? normalized.toLowerCase() : normalized;
    return (this.options.excludedPaths ?? []).some((value) => {
      const excluded = this.relativeFile(value).replaceAll("\\", "/").replace(/\/$/u, "");
      const target = fold ? excluded.toLowerCase() : excluded;
      return candidate === target || candidate.startsWith(`${target}/`);
    });
  }

  private async assertOperational(knownStatus?: StatusResult): Promise<void> {
    await this.assertIdentity();
    const repository = this.requireRepository();
    const status = knownStatus ?? (await this.git.status());
    if (status.conflicted.length > 0) throw new Error("Git repository contains unresolved conflicts");
    const names = [
      "MERGE_HEAD",
      "REBASE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "rebase-merge",
      "rebase-apply",
      "sequencer",
    ];
    const paths = (await this.git.revparse(names.flatMap((name) => ["--git-path", name]))).trim().split("\n");
    if (paths.length !== names.length) throw new Error("Git returned an invalid operation path list");
    for (const path of paths) {
      if (await exists(resolve(repository, path))) throw new Error("Git history operation is still active");
    }
    if ((await this.git.subModule(["status"])).trim() !== "")
      throw new Error("Git submodules require separate checkpoint management");
  }

  private async assertIdentity(): Promise<void> {
    const identity = await repositoryIdentity(this.reader, this.requireRepository());
    if (identity.repository !== this.repository || identity.commonDirectory !== this.commonDirectory)
      throw new Error("Workspace Git repository identity changed; reopen the workspace");
  }

  private resolveCommit(value: string): Promise<string> {
    return resolveCommit(this.reader, value);
  }

  private relativeFile(value: string): string {
    const absolute = isAbsolute(value) ? resolve(value) : resolve(this.repository ?? this.workspace, value);
    const root = this.repository ?? this.workspace;
    if (!isWithin(root, absolute) || samePath(absolute, root))
      throw new Error("Git file path must remain inside the repository");
    return relative(root, absolute).replaceAll("\\", "/");
  }

  private async assertFileParents(path: string): Promise<void> {
    const repository = this.requireRepository();
    const absolute = resolve(repository, path);
    if (isGitMetadataPath(path)) throw new Error("Git metadata cannot be restored");
    let parent = resolve(absolute, "..");
    while (!samePath(parent, repository)) {
      if (!isWithin(repository, parent)) throw new Error("File parent is outside the repository");
      if (await exists(parent)) {
        const value = await lstat(parent);
        if (value.isSymbolicLink() || !value.isDirectory())
          throw new Error("File restoration parent is not a regular directory");
      }
      const next = resolve(parent, "..");
      if (samePath(next, parent)) throw new Error("File parent is outside the repository");
      parent = next;
    }
  }

  private acquireLock(scope?: string): Promise<{ close(): Promise<void> }> {
    return this.records.acquireLock(scope);
  }

  private requireRepository(): string {
    const repository = this.repository;
    if (repository === undefined) throw new Error("Workspace has no Git repository");
    return repository;
  }
  private assertWritable(): void {
    if (this.readOnly) throw new Error("Git workspace is read-only");
  }
}

export {
  openShadowGitSnapshotStore,
  type ShadowGitSnapshotOptions,
  type ShadowGitSnapshotStore,
  type StagedShadowGitRevert,
} from "./shadow-git-snapshot.js";

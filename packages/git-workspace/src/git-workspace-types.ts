import { MayError } from "@sortedyuan/may/core";

/** @experimental */
export interface ProjectGitWorkspaceOptions {
  readonly workspace: string;
  readonly autoCommit?: boolean;
  readonly readOnly?: boolean;
  readonly dataRoot?: string;
  readonly worktreesRoot?: string;
  readonly excludedPaths?: readonly string[];
  readonly authorizeCommit?: (request: GitCommitRequest) => boolean | Promise<boolean>;
  /** 延迟到 beginRound 才初始化仓库和 checkpoint 存储。 */
  readonly deferInitialization?: boolean;
}

/** @experimental */
export interface GitCommitRequest {
  readonly workspace: string;
  readonly sessionId: string;
  readonly runId?: string;
  readonly runIds?: readonly string[];
  readonly initial: boolean;
  readonly message: string;
  readonly paths: readonly string[];
}

/** @experimental */
export interface GitWorkspaceStatus {
  readonly workspace: string;
  readonly repository?: string;
  readonly projectId: string;
  readonly autoCommit: boolean;
  readonly readOnly: boolean;
  readonly state: "unmanaged" | "unborn" | "ready";
  readonly branch?: string;
  readonly commit?: string;
  readonly detached: boolean;
  readonly dirty: boolean;
}

/** @experimental */
export interface GitCheckpoint {
  readonly id: string;
  readonly sessionId: string;
  readonly runId?: string;
  readonly runIds?: readonly string[];
  readonly historyPosition?: number | string;
  readonly workspace: string;
  readonly repository: string;
  readonly fromCommit?: string;
  readonly commit?: string;
  readonly branch?: string;
  readonly status: "committed" | "unchanged" | "uncommitted" | "failed";
  readonly createdAt: number;
  readonly recovered?: boolean;
  readonly error?: string;
}

/** @experimental */
export interface GitRoundOptions {
  readonly sessionId: string;
  readonly runId?: string;
  readonly historyPosition?: number | string;
}

/** @experimental */
export interface GitRoundCompletion {
  readonly outcome: "completed" | "failed" | "cancelled";
  readonly commitMessage?: string;
  readonly runId?: string;
  readonly runIds?: readonly string[];
  readonly historyPosition?: number | string;
}

/** @experimental */
export interface GitRoundLease {
  readonly fromCommit?: string;
  complete(options: GitRoundCompletion): Promise<GitCheckpoint>;
  close(): Promise<void>;
}

/** @experimental */
export interface GitWorkspaceDiff {
  readonly from: string;
  readonly to?: string;
  readonly patch: string;
  readonly files: readonly GitDiffFile[];
  readonly insertions: number;
  readonly deletions: number;
  readonly untracked: readonly string[];
}

/** @experimental */
export interface GitDiffFile {
  readonly path: string;
  readonly previousPath?: string;
  readonly status: "added" | "modified" | "deleted" | "renamed" | "copied" | "typechanged" | "untracked" | "unknown";
  readonly patch: string;
  readonly binary: boolean;
  readonly insertions: number;
  readonly deletions: number;
}

/** @experimental */
export interface GitRestorePreview {
  readonly checkpointId: string;
  readonly commit: string;
  readonly workspace: string;
  readonly files: readonly GitRestoreFile[];
}

/** @experimental */
export interface GitRestoreFile {
  readonly path: string;
  readonly beforeFingerprint?: string;
  readonly targetMode?: "100644" | "100755";
  readonly contentBase64?: string;
  readonly binary: boolean;
  readonly patch: string;
}

/** @experimental */
export interface GitRestoreOptions {
  readonly sessionId: string;
  readonly runId?: string;
  readonly historyPosition?: number | string;
  readonly commitMessage?: string;
}

/** @experimental */
export interface ManagedGitWorktree {
  readonly id: string;
  readonly projectId: string;
  readonly repository: string;
  readonly sourceWorkspace: string;
  readonly sourceSessionId: string;
  readonly historyPosition: number | string;
  readonly checkpointId: string;
  readonly commit: string;
  readonly path: string;
  readonly workspace: string;
  readonly branch: string;
  readonly sessions: readonly string[];
  readonly processes: readonly number[];
  readonly status: "creating" | "ready" | "failed" | "deleted";
  readonly createdAt: number;
  readonly error?: string;
}

export interface CommitIntent {
  readonly checkpoint: GitCheckpoint;
  readonly phase: "planned" | "committed";
  readonly tree: string;
  readonly commit?: string;
}

/** @experimental */
export class GitCheckpointError extends MayError<"GIT_CHECKPOINT_FAILED"> {
  constructor(
    readonly checkpoint: GitCheckpoint,
    cause: unknown,
  ) {
    super("GIT_CHECKPOINT_FAILED", checkpoint.error ?? "Git checkpoint failed", { cause });
  }
}

/** @experimental */
export class GitWorkspaceConflictError extends MayError<"GIT_WORKSPACE_CONFLICT"> {
  constructor(message: string, options?: ErrorOptions) {
    super("GIT_WORKSPACE_CONFLICT", message, options);
  }
}

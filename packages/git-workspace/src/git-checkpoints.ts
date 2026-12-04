import { randomUUID } from "node:crypto";
import type { SimpleGit, StatusResult } from "simple-git";
import { omitUndefined } from "@sortedyuan/may/core";
import type { GitRecordStore } from "./git-record-store.js";
import { literalPath } from "./git-repo.js";
import {
  GitCheckpointError,
  type CommitIntent,
  type GitCheckpoint,
  type GitCommitRequest,
  type GitRoundCompletion,
  type GitRoundLease,
  type GitRoundOptions,
  type GitWorkspaceStatus,
  type ProjectGitWorkspaceOptions,
} from "./git-workspace-types.js";

interface GitCheckpointOptions {
  readonly authorizeCommit: ProjectGitWorkspaceOptions["authorizeCommit"];
  readonly workspace: string;
  readonly autoCommit: boolean;
  readonly readOnly: boolean;
  readonly git: SimpleGit;
  readonly records: GitRecordStore;
  initialize(): Promise<void>;
  requireRepository(): string;
  assertWritable(): void;
  assertOperational(status?: StatusResult): Promise<void>;
  inspectStatus(): Promise<{ readonly state: GitWorkspaceStatus; readonly files?: StatusResult }>;
  status(): Promise<GitWorkspaceStatus>;
  resolveCommit(input: string): Promise<string>;
  commitPaths(status: StatusResult): Promise<string[]>;
}

export class GitCheckpoints {
  constructor(private readonly options: GitCheckpointOptions) {}

  private get workspace(): string {
    return this.options.workspace;
  }

  private get autoCommit(): boolean {
    return this.options.autoCommit;
  }

  private get readOnly(): boolean {
    return this.options.readOnly;
  }

  private get git(): SimpleGit {
    return this.options.git;
  }

  private get records(): GitRecordStore {
    return this.options.records;
  }

  private initialize(): Promise<void> {
    return this.options.initialize();
  }

  private requireRepository(): string {
    return this.options.requireRepository();
  }

  private assertWritable(): void {
    this.options.assertWritable();
  }

  private assertOperational(status?: StatusResult): Promise<void> {
    return this.options.assertOperational(status);
  }

  private inspectStatus() {
    return this.options.inspectStatus();
  }

  private status(): Promise<GitWorkspaceStatus> {
    return this.options.status();
  }

  private resolveCommit(input: string): Promise<string> {
    return this.options.resolveCommit(input);
  }

  private commitPaths(status: StatusResult): Promise<string[]> {
    return this.options.commitPaths(status);
  }

  private acquireLock(): Promise<{ close(): Promise<void> }> {
    return this.records.acquireLock();
  }

  private readRecords<T>(kind: string): Promise<T[]> {
    return this.records.readRecords(kind);
  }

  private writeRecord(kind: string, id: string, value: GitCheckpoint): Promise<void> {
    return this.records.writeRecord(kind, id, value);
  }

  private writeIntent(value: CommitIntent): Promise<void> {
    return this.records.writeIntent(value);
  }

  async prepare(sessionId: string): Promise<GitCheckpoint> {
    await this.initialize();
    this.requireRepository();
    const lock = await this.acquireLock();
    try {
      await this.recoverIntent();
      return await this.saveCheckpoint(
        { sessionId },
        undefined,
        "Save initial workspace checkpoint",
        true,
        "completed",
      );
    } finally {
      await lock.close();
    }
  }

  async beginRound(options: GitRoundOptions): Promise<GitRoundLease> {
    await this.initialize();
    this.requireRepository();
    const lock = await this.acquireLock();
    try {
      await this.recoverIntent();
      if (this.autoCommit && !this.readOnly) await this.assertOperational();
      const checkpoints = await this.checkpoints(options.sessionId);
      const hasInitialVersion = checkpoints.some(
        (value) =>
          value.workspace === this.workspace &&
          ((value.commit !== undefined && (value.status === "committed" || value.status === "unchanged")) ||
            (!this.autoCommit && value.status === "uncommitted")),
      );
      if (!hasInitialVersion || this.autoCommit) {
        await this.saveCheckpoint(
          { sessionId: options.sessionId },
          undefined,
          "Save initial workspace checkpoint",
          true,
          "completed",
        );
      }
      const fromCommit = (await this.status()).commit;
      let finished = false;
      return {
        ...omitUndefined({ fromCommit }),
        complete: async (completion) => {
          if (finished) throw new Error("Git round lease has already completed");
          finished = true;
          try {
            return await this.saveCheckpoint(
              {
                ...options,
                ...omitUndefined({
                  runId: completion.runId,
                  runIds: completion.runIds,
                  historyPosition: completion.historyPosition,
                }),
              },
              fromCommit,
              completion.commitMessage ?? "Save workspace changes after agent run",
              false,
              completion.outcome,
            );
          } finally {
            await lock.close();
          }
        },
        close: async () => {
          finished = true;
          await lock.close();
        },
      };
    } catch (error) {
      await lock.close();
      throw error;
    }
  }

  async checkpoints(sessionId?: string): Promise<readonly GitCheckpoint[]> {
    const entries = await this.readRecords<GitCheckpoint>("checkpoints");
    return entries
      .filter((value) => sessionId === undefined || value.sessionId === sessionId)
      .sort((left, right) => left.createdAt - right.createdAt);
  }

  async bindCheckpoint(id: string, historyPosition: number | string): Promise<GitCheckpoint> {
    this.assertWritable();
    const checkpoint = await this.checkpoint(id);
    const value = { ...checkpoint, historyPosition };
    await this.writeRecord("checkpoints", id, value);
    return value;
  }

  async checkpointByRun(sessionId: string, runId: string): Promise<GitCheckpoint | undefined> {
    return [...(await this.checkpoints(sessionId))]
      .reverse()
      .find((value) => value.runId === runId || value.runIds?.includes(runId));
  }

  async checkpoint(id: string): Promise<GitCheckpoint> {
    const value = await this.records.readRecord<GitCheckpoint>("checkpoints", id);
    if (!value || value.id !== id) throw new Error("Git checkpoint does not belong to this project");
    return value;
  }

  async saveCheckpoint(
    options: { sessionId: string; runId?: string; runIds?: readonly string[]; historyPosition?: number | string },
    fromCommit: string | undefined,
    message: string,
    initial: boolean,
    outcome: GitRoundCompletion["outcome"],
  ): Promise<GitCheckpoint> {
    const id = randomUUID();
    const { state, files: status } = await this.inspectStatus();
    if (!status) throw new Error("Git checkpoint requires a managed repository");
    const base: GitCheckpoint = {
      id,
      ...options,
      workspace: this.workspace,
      repository: this.requireRepository(),
      ...omitUndefined({ fromCommit: fromCommit ?? state.commit, branch: state.branch }),
      createdAt: Date.now(),
      status: "unchanged",
    };
    let appliedCommit: string | undefined;
    try {
      if (outcome !== "completed" || !this.autoCommit || this.readOnly) {
        const value: GitCheckpoint = {
          ...base,
          status: state.commit === undefined || !status.isClean() ? "uncommitted" : "unchanged",
          ...omitUndefined({ commit: state.commit }),
        };
        if (!this.readOnly) await this.saveProtectedCheckpoint(value);
        return value;
      }
      await this.assertOperational(status);
      const paths = await this.commitPaths(status);
      if (state.commit !== undefined && paths.length === 0) {
        const value: GitCheckpoint = { ...base, commit: state.commit, status: "unchanged" };
        await this.saveProtectedCheckpoint(value);
        return value;
      }
      if (!/^[\x20-\x7e\r\n]+$/u.test(message) || !/[A-Za-z]/u.test(message))
        throw new Error("Automatic Git commit message must be English");
      const request: GitCommitRequest = omitUndefined({
        workspace: this.workspace,
        sessionId: options.sessionId,
        runId: options.runId,
        initial,
        message,
        paths,
      });
      if (this.options.authorizeCommit !== undefined && !(await this.options.authorizeCommit(request)))
        throw new Error("Git commit authorization was rejected");
      if (paths.length > 0) await this.git.add(["--all", "--", ...paths.map(literalPath)]);
      const tree = (await this.git.raw(["write-tree"])).trim();
      const intent: CommitIntent = { checkpoint: base, phase: "planned", tree };
      await this.writeIntent(intent);
      await this.git.commit(message, [], state.commit === undefined ? { "--allow-empty": null } : {});
      const commit = await this.resolveCommit("HEAD");
      if (commit === state.commit)
        throw new Error("Git commit did not create a new version; inspect project Hooks and signing configuration");
      appliedCommit = commit;
      await this.writeIntent({ ...intent, phase: "committed", commit });
      const remaining = await this.commitPaths(await this.git.status(["--untracked-files=all"]));
      if (remaining.length > 0) {
        const error = new Error(
          "Workspace changed during Git commit; the created commit is partial and working changes remain",
        );
        await this.writeIntent({
          ...intent,
          checkpoint: { ...base, commit, status: "failed", error: error.message },
          phase: "committed",
          commit,
        });
        throw error;
      }
      const value: GitCheckpoint = { ...base, commit, status: "committed" };
      await this.saveProtectedCheckpoint(value);
      await this.records.removeIntent();
      return value;
    } catch (error) {
      const value: GitCheckpoint = {
        ...base,
        ...omitUndefined({ commit: appliedCommit }),
        status: "failed",
        error: errorMessage(error),
      };
      if (!this.readOnly) {
        try {
          await this.saveProtectedCheckpoint(value);
        } catch (persistenceError) {
          throw new GitCheckpointError(
            value,
            new AggregateError([error, persistenceError], "Checkpoint and failure record could not be persisted"),
          );
        }
      }
      throw new GitCheckpointError(value, error);
    }
  }

  async recoverIntent(): Promise<void> {
    if (this.readOnly) return;
    const intent = await this.records.readIntent();
    if (intent === undefined) return;
    const state = await this.status();
    if (state.commit === undefined) {
      if (intent.phase === "planned" && intent.checkpoint.fromCommit === undefined) {
        await this.records.removeIntent();
        return;
      }
      throw new Error("Pending checkpoint commit cannot be recovered without Git HEAD");
    }
    let commit = intent.commit;
    if (intent.phase === "planned") {
      if (state.commit === intent.checkpoint.fromCommit) {
        await this.records.removeIntent();
        return;
      }
      const tree = (await this.git.revparse([`${state.commit}^{tree}`])).trim();
      const parents = (await this.git.show(["--no-patch", "--format=%P", state.commit])).trim();
      if (tree !== intent.tree || parents !== (intent.checkpoint.fromCommit ?? "")) {
        throw new Error("Pending checkpoint requires inspection because Git history changed");
      }
      commit = state.commit;
    }
    if (commit === undefined) throw new Error("Pending checkpoint has no committed version");
    await this.resolveCommit(commit);
    const remaining =
      state.commit === commit ? await this.commitPaths(await this.git.status(["--untracked-files=all"])) : [];
    const incomplete = intent.checkpoint.status === "failed" || remaining.length > 0;
    await this.saveProtectedCheckpoint({
      ...intent.checkpoint,
      commit,
      status: incomplete ? "failed" : "committed",
      recovered: true,
      ...(incomplete
        ? { error: intent.checkpoint.error ?? "Workspace has unsaved changes after the recovered Git commit" }
        : {}),
    });
    await this.records.removeIntent();
  }

  private async saveProtectedCheckpoint(value: GitCheckpoint): Promise<void> {
    if (value.commit !== undefined) {
      await this.git.raw(["update-ref", `refs/may/checkpoints/${value.id}`, value.commit]);
      if (value.fromCommit !== undefined)
        await this.git.raw(["update-ref", `refs/may/checkpoint-starts/${value.id}`, value.fromCommit]);
    }
    await this.writeRecord("checkpoints", value.id, value);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

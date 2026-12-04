import { GitWorkspaceConflictError } from "@sortedyuan/git-workspace";
import { AsyncEventQueue, isStreamingMayEvent, RunCancelledError } from "@sortedyuan/may/core";
import { GOAL_STATE_KEY } from "@sortedyuan/goals";
import type { SessionSteerOptions, SessionSubmitOptions } from "@sortedyuan/may/session";
import type { MaybeCodeEvent, MaybeCodeRun } from "./events.js";
import type { MaybeCodeWorkspaceGit } from "./workspace-git.js";
import type { MaybeCodeWorkspaceMcp } from "./workspace-mcp.js";
import type { BaseWorkspace, WorkspaceState } from "./workspace-state.js";

export class MaybeCodeWorkspaceOperations {
  private operation: Promise<unknown> | undefined;
  private readonly pendingInputs = new Set<AbortController>();
  private inputEpoch = 0;
  private pendingSteering = 0;

  constructor(
    private readonly state: WorkspaceState,
    private readonly manager: BaseWorkspace,
    private readonly throwIfClosed: () => void,
    private readonly mcpBusy: () => boolean,
    private readonly abortMcp: (reason?: string) => void,
  ) {}

  get isRunning(): boolean {
    return this.operation !== undefined || this.manager.isRunning || this.mcpBusy() || this.hasPendingInput;
  }

  private get hasPendingInput(): boolean {
    return this.pendingInputs.size > 0 || this.pendingSteering > 0;
  }

  assertAvailable(): void {
    this.throwIfClosed();
    if (this.operation)
      throw new GitWorkspaceConflictError("Finish the active workspace operation before changing Session state");
  }

  run<T>(work: () => Promise<T>, requireIdle: boolean, hasMcpInteractions: () => boolean): Promise<T> {
    if (requireIdle) {
      this.throwIfClosed();
      if (this.isRunning || this.manager.activeApplication.getGoal()?.status === "active" || hasMcpInteractions())
        throw new Error("Finish the active operation before changing the workspace");
    } else {
      this.assertAvailable();
    }
    if (this.manager.activeApplication.getGoal()?.status === "active")
      throw new GitWorkspaceConflictError("Pause or finish the active Goal before changing the workspace");
    const previousSessionId = this.manager.sessionId;
    const previousOptions = this.state.options;
    const operation = Promise.resolve()
      .then(work)
      .catch((error) => {
        if (this.manager.sessionId === previousSessionId) this.state.options = previousOptions;
        throw error;
      });
    this.operation = operation;
    return operation.finally(() => {
      if (this.operation === operation) this.operation = undefined;
    });
  }

  get pendingOperation(): Promise<unknown> | undefined {
    return this.operation;
  }

  async submit(options: SessionSubmitOptions): Promise<MaybeCodeRun> {
    this.assertAvailable();
    const controller = new AbortController();
    this.pendingInputs.add(controller);
    try {
      return await this.manager.submit({
        ...options,
        signal: options.signal === undefined ? controller.signal : AbortSignal.any([controller.signal, options.signal]),
      });
    } finally {
      this.pendingInputs.delete(controller);
    }
  }

  async steer(options: SessionSteerOptions) {
    this.assertAvailable();
    const epoch = this.inputEpoch;
    this.pendingSteering++;
    try {
      return await this.manager.runStateTransition(
        (app) => {
          if (epoch !== this.inputEpoch) throw new RunCancelledError("Input cancelled before acceptance");
          return app.steer(options);
        },
        { requireIdle: false },
      );
    } finally {
      this.pendingSteering--;
    }
  }

  cancel(reason?: string): boolean {
    this.inputEpoch++;
    const pending = this.hasPendingInput || this.mcpBusy();
    for (const controller of this.pendingInputs)
      controller.abort(new RunCancelledError(reason ?? "Input cancelled before execution"));
    this.abortMcp(reason);
    return this.manager.cancel(reason) || pending;
  }
}

export class MaybeCodeWorkspaceLifecycle {
  readonly events = new AsyncEventQueue<MaybeCodeEvent>({
    maxBufferedValues: 1024,
    isDroppable: (event) =>
      event.type === "mcp.resource.updated" || (event.type === "run.event" && isStreamingMayEvent(event.event)),
  });
  private readonly relay: Promise<void>;
  private closing: Promise<void> | undefined;

  constructor(
    private readonly state: WorkspaceState,
    private readonly manager: BaseWorkspace,
    private readonly operations: MaybeCodeWorkspaceOperations,
    private readonly git: MaybeCodeWorkspaceGit,
    private readonly mcp: MaybeCodeWorkspaceMcp,
    private readonly ownsSession: (id: string) => boolean,
  ) {
    this.relay = this.relayEvents();
  }

  close(): Promise<void> {
    return (this.closing ??= this.closeOnce());
  }

  private async closeOnce(): Promise<void> {
    const watchesClosing = this.mcp.closeWatches("MaybeCode workspace is closing");
    const operation = this.operations.pendingOperation;
    if (operation) await Promise.allSettled([operation]);
    const failures: unknown[] = [];
    try {
      await this.manager.close();
      await removeEmptySessions(this.state);
    } catch (error) {
      failures.push(error);
    }
    try {
      await this.git.releaseWorktreeProcess();
    } catch (error) {
      failures.push(error);
    }
    try {
      await this.state.options.closeOwnedResources?.();
    } catch (error) {
      failures.push(error);
    }
    failures.push(...(await watchesClosing).flatMap((result) => (result.status === "rejected" ? [result.reason] : [])));
    try {
      await this.mcp.disconnectMcpEvents();
      await Promise.all([this.relay, ...this.mcp.mcpEventRelays]);
    } catch (error) {
      failures.push(error);
    } finally {
      this.events.close();
    }
    failures.push(...this.mcp.mcpRelayErrors);
    if (failures.length > 0) throw new AggregateError(failures, "MaybeCode workspace failed to close");
  }

  private async relayEvents(): Promise<void> {
    for await (const event of this.manager.events) {
      if (event.type === "session.changed" || event.type === "model.changed") this.mcp.connectMcpEvents();
      if (
        event.type === "mcp.interaction.requested" &&
        (event.request.owner.workspaceId !== this.manager.workspace || !this.ownsSession(event.request.owner.sessionId))
      )
        continue;
      this.events.push(event);
    }
  }
}

async function removeEmptySessions(state: WorkspaceState): Promise<void> {
  const { store, catalog } = state.options;
  for (const [sessionId, workspace] of state.createdSessions) {
    const history = await store.read(sessionId);
    if (
      history.some(
        (event) =>
          event.type === "input.submitted" ||
          event.type === "input.steering.queued" ||
          event.type === "run.started" ||
          event.type === "assistant.completed" ||
          (event.type === "session.created" && event.fork !== undefined) ||
          (event.type === "state.updated" && event.key === GOAL_STATE_KEY),
      )
    )
      continue;
    if (!store.delete || !catalog.remove)
      throw new Error("Empty Session cleanup requires store and catalog deletion support");
    await store.delete(sessionId);
    await catalog.remove(sessionId, workspace);
  }
}

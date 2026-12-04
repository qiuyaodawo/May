import type { ContextCompactionResult, ContextCompactionStrategy, ContextInspection } from "../context/index.js";
import { AsyncEventQueue, isStreamingMayEvent } from "../core/index.js";
import type {
  ApprovalDecision,
  ApprovalDenialOptions,
  ApprovalResolveOptions,
  CreatePermissionRuleOptions,
  PermissionCheck,
  PersistentPermissionRule,
} from "../permissions/index.js";
import type {
  SessionEvent,
  SessionHistoryPage,
  SessionHistoryQuery,
  SessionStore,
  SessionSubmitOptions,
  SessionSummary,
  SessionBranchNode,
  SessionBranchPosition,
} from "../session/index.js";
import { readSessionBranchNode, readSessionBranchPositions } from "../session/index.js";

import type { AgentController, AgentWorkspaceController } from "./controller.js";
import type { AgentWorkspaceForkOptions } from "./options.js";
import type { AgentApplicationEvent, AgentRun, AgentWorkspaceEvent } from "./events.js";
import { AsyncStateSerializer } from "../core/index.js";
import { SessionCatalogSync } from "./session-catalog-sync.js";
import type {
  AgentApplicationTransitionOptions,
  AgentStateTransitionOptions,
  AgentWorkspaceOptions,
} from "./workspace-options.js";
import {
  openForkedWorkspaceSession,
  openInitialWorkspaceSession,
  validateResumedSession,
} from "./workspace-transitions.js";

export { summarizeSessionHistory } from "./session-catalog-sync.js";
export type {
  AgentApplicationSelection,
  AgentApplicationTransitionOptions,
  AgentStateTransitionOptions,
  AgentWorkspaceOptions,
  SessionSummaryFactory,
} from "./workspace-options.js";

/**
 * Multi-session lifecycle shared by headless Agent applications.
 *
 * Model/profile state remains product-owned. `transitionApplication` provides
 * the same serialized, idle-only replacement primitive used by session changes
 * so a product can rebuild an application after changing model configuration.
 * @experimental
 */
export class AgentWorkspace<
  ApplicationEvent = AgentApplicationEvent,
  ExtensionEvent = never,
  CompactionSelection = ContextCompactionStrategy,
  Run extends AgentRun = AgentRun,
  Application extends AgentController<ApplicationEvent, CompactionSelection, Run> = AgentController<
    ApplicationEvent,
    CompactionSelection,
    Run
  >,
> implements AgentWorkspaceController<ApplicationEvent, ExtensionEvent, CompactionSelection, Run> {
  readonly events: AsyncIterable<AgentWorkspaceEvent<ApplicationEvent, ExtensionEvent>>;
  private currentWorkspace: string;

  private readonly store: SessionStore;
  private readonly openApplication: AgentWorkspaceOptions<
    ApplicationEvent,
    CompactionSelection,
    Application
  >["openApplication"];
  private readonly sessionCatalog: SessionCatalogSync;
  private readonly eventQueue: AsyncEventQueue<AgentWorkspaceEvent<ApplicationEvent, ExtensionEvent>>;
  private readonly state = new AsyncStateSerializer();
  private application: Application;
  private eventRelay: Promise<void>;
  private closePromise: Promise<void> | undefined;
  private brokenError: unknown;
  private closed = false;

  private constructor(
    options: AgentWorkspaceOptions<ApplicationEvent, CompactionSelection, Application>,
    application: Application,
    resumed: boolean,
  ) {
    this.store = options.store;
    this.openApplication = options.openApplication;
    this.sessionCatalog = new SessionCatalogSync(
      options.catalog,
      options.workspacePaths,
      options.summarizeSession,
      options.now,
    );
    this.currentWorkspace = options.workspace;
    this.eventQueue = new AsyncEventQueue({
      maxBufferedValues: 1024,
      isDroppable: (value) => isDroppableWorkspaceEvent(value, options.isDroppableEvent),
    });
    this.events = this.eventQueue;
    this.application = application;
    this.eventRelay = this.relayEvents(application);
    this.eventQueue.push({
      type: "session.changed",
      sessionId: application.sessionId,
      resumed,
    });
  }

  static async open<
    ApplicationEvent = AgentApplicationEvent,
    ExtensionEvent = never,
    CompactionSelection = ContextCompactionStrategy,
    Run extends AgentRun = AgentRun,
    Application extends AgentController<ApplicationEvent, CompactionSelection, Run> = AgentController<
      ApplicationEvent,
      CompactionSelection,
      Run
    >,
  >(
    options: AgentWorkspaceOptions<ApplicationEvent, CompactionSelection, Application>,
  ): Promise<AgentWorkspace<ApplicationEvent, ExtensionEvent, CompactionSelection, Run, Application>> {
    const { application, workspace: selectedWorkspace, resumed } = await openInitialWorkspaceSession(options);
    const workspace = new AgentWorkspace<ApplicationEvent, ExtensionEvent, CompactionSelection, Run, Application>(
      options,
      application,
      resumed,
    );
    workspace.currentWorkspace = selectedWorkspace;
    try {
      await workspace.recordCurrentSession();
    } catch (error) {
      try {
        await workspace.close();
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], "Session catalog recording and workspace cleanup failed", {
          cause: error,
        });
      }
      throw error;
    }
    return workspace;
  }

  get sessionId(): string {
    return this.application.sessionId;
  }

  get workspace(): string {
    return this.currentWorkspace;
  }

  get isRunning(): boolean {
    return this.application.isRunning;
  }

  /** Product wrappers may read application-owned metadata such as model info. */
  get activeApplication(): Application {
    return this.application;
  }

  async submit(options: SessionSubmitOptions): Promise<Run> {
    this.throwIfClosed();
    return this.state.run(async () => {
      this.throwIfClosed();
      await this.recordCurrentSession();
      return this.withSessionRecord(await this.application.submit(options));
    });
  }

  /** Prepare user input on the Session state queue, then submit to the same application. */
  submitPrepared(prepare: () => SessionSubmitOptions | Promise<SessionSubmitOptions>): Promise<Run> {
    this.throwIfClosed();
    return this.state.run(async () => {
      this.throwIfClosed();
      this.assertIdle("Cannot prepare input while an operation is active");
      const options = await prepare();
      options.signal?.throwIfAborted();
      await this.recordCurrentSession();
      return this.withSessionRecord(await this.application.submit(options));
    });
  }

  async retry(): Promise<Run> {
    this.throwIfClosed();
    return this.state.run(async () => {
      this.throwIfClosed();
      await this.recordCurrentSession();
      return this.withSessionRecord(await this.application.retry());
    });
  }

  listRecoveries() {
    return this.application.listRecoveries();
  }

  resolveRecovery(id: string, finding: string): Promise<void> {
    this.throwIfClosed();
    return this.state.run(async () => {
      this.throwIfClosed();
      this.assertIdle("Cannot resolve recovery while an operation is active");
      if (!this.application.resolveRecovery) throw new Error("Recovery resolution is unsupported");
      await this.application.resolveRecovery(id, finding);
      await this.recordCurrentSession();
    });
  }

  cancel(reason?: string): boolean {
    return this.application.cancel(reason);
  }

  resolveApproval(
    requestId: string,
    decision: ApprovalDecision,
    options?: ApprovalResolveOptions | ApprovalDenialOptions,
  ): Promise<boolean> {
    this.throwIfClosed();
    return this.application.resolveApproval(requestId, decision, options);
  }

  listPermissionRules(scopeId?: string): Promise<readonly PersistentPermissionRule[]> {
    this.throwIfClosed();
    if (this.application.listPermissionRules === undefined)
      throw new Error("Application does not support permission rules");
    return this.application.listPermissionRules(scopeId);
  }

  createPermissionRule(
    check: PermissionCheck,
    options: CreatePermissionRuleOptions,
  ): Promise<PersistentPermissionRule> {
    this.throwIfClosed();
    if (this.application.createPermissionRule === undefined)
      throw new Error("Application does not support permission rules");
    return this.application.createPermissionRule(check, options);
  }

  createPermissionRuleFrom(sourceId: string, options: CreatePermissionRuleOptions): Promise<PersistentPermissionRule> {
    this.throwIfClosed();
    if (this.application.createPermissionRuleFrom === undefined)
      throw new Error("Application does not support permission rule range reuse");
    return this.application.createPermissionRuleFrom(sourceId, options);
  }

  revokePermissionRule(id: string): Promise<boolean> {
    this.throwIfClosed();
    if (this.application.revokePermissionRule === undefined)
      throw new Error("Application does not support permission rules");
    return this.application.revokePermissionRule(id);
  }

  listSessions(): Promise<readonly SessionSummary[]> {
    this.throwIfClosed();
    return this.listFamilySessions();
  }

  readSessionHistory(sessionId: string): Promise<readonly SessionEvent[]> {
    this.throwIfClosed();
    return this.state.run(async () => {
      const known = (await this.listFamilySessions()).some((session) => session.id === sessionId);
      if (!known) throw new Error("Session does not belong to this workspace");
      if (!this.store.inspect) throw new Error("Session store does not support read-only inspection");
      return this.store.inspect(sessionId);
    });
  }

  async branchPositions(): Promise<readonly SessionBranchPosition[]> {
    return readSessionBranchPositions(await this.history());
  }

  readSessionBranchTree(): Promise<readonly SessionBranchNode[]> {
    this.throwIfClosed();
    return this.state.run(async () => {
      const inspect = this.store.inspect?.bind(this.store);
      if (inspect === undefined) throw new Error("Session tree requires read-only store inspection");
      const sessions = await this.listFamilySessions();
      return Promise.all(sessions.map(async (session) => readSessionBranchNode(await inspect(session.id))));
    });
  }

  forkSession(sourceId: string, positionSeq: number, options: AgentWorkspaceForkOptions = {}): Promise<string> {
    this.throwIfClosed();
    return this.state.run(async () => {
      this.assertIdle("Cannot fork sessions while an operation is active");
      const known = (await this.listFamilySessions()).some((session) => session.id === sourceId);
      if (!known) throw new Error("Source Session does not belong to this workspace");
      const workspace = options.workspace ?? this.workspace;
      const next = await openForkedWorkspaceSession({
        sourceId,
        positionSeq,
        workspace,
        metadata: options.metadata,
        store: this.store,
        openApplication: (selection) => this.openApplication(selection),
        record: (application, location) => this.recordCurrentSession(application, location),
      });
      await this.replaceSession(next, workspace, false);
      this.eventQueue.push({
        type: "session.forked",
        sessionId: next.sessionId,
        sourceId,
        positionSeq,
        workspace: this.workspace,
      });
      return next.sessionId;
    });
  }

  async newSession(): Promise<string> {
    return this.state.run(async () => {
      this.assertIdle("Cannot switch sessions while an operation is active");
      const next = await this.openApplication({ resume: false, workspace: this.workspace });
      await this.replaceApplication(next, false);
      return next.sessionId;
    });
  }

  async resumeSession(sessionId: string): Promise<void> {
    return this.state.run(async () => {
      this.assertIdle("Cannot switch sessions while an operation is active");
      if (sessionId === this.sessionId) return;
      const summary = (await this.listFamilySessions()).find((session) => session.id === sessionId);
      if (summary === undefined) throw new Error("Session does not belong to this workspace family");
      const next = await this.openApplication({ sessionId, resume: true, workspace: summary.workspace });
      await validateResumedSession(next, sessionId);
      await this.replaceSession(next, summary.workspace, true);
    });
  }

  async renameSession(sessionId: string, title: string): Promise<void> {
    return this.state.run(async () => {
      this.assertIdle("Cannot rename sessions while an operation is active");
      await this.sessionCatalog.rename(this.workspace, sessionId, title);
    });
  }

  async deleteSession(sessionId: string): Promise<boolean> {
    return this.state.run(async () => {
      this.assertIdle("Cannot delete sessions while an operation is active");
      if (sessionId === this.sessionId) {
        throw new Error("Cannot delete the active session");
      }
      return this.sessionCatalog.remove(this.workspace, this.store, sessionId);
    });
  }

  history(): Promise<readonly SessionEvent[]> {
    return this.application.history();
  }

  queryHistory(query: SessionHistoryQuery = {}): Promise<SessionHistoryPage> {
    return this.application.queryHistory(query);
  }

  inspectContext(): Promise<ContextInspection | undefined> {
    this.throwIfClosed();
    return this.application.inspectContext();
  }

  compactContext(selection?: CompactionSelection): Promise<ContextCompactionResult> {
    return this.state.run(async () => {
      this.assertIdle("Cannot compact context while an operation is active");
      return this.application.compactContext(selection);
    });
  }

  /**
   * Run product-owned state work on the same queue as session operations.
   * The callback must not call another serialized AgentWorkspace method.
   */
  runStateTransition<T>(
    operation: (application: Application) => T | Promise<T>,
    options: AgentStateTransitionOptions = {},
  ): Promise<T> {
    this.throwIfClosed();
    return this.state.run(async () => {
      if (options.requireIdle !== false) {
        this.assertIdle(
          options.activeOperationMessage ?? "Cannot change application state while an operation is active",
        );
      }
      return operation(this.application);
    });
  }

  /**
   * Atomically replace the active application for a product-owned transition,
   * such as switching a model profile. Creation happens before the old instance
   * is closed; failure leaves the old application active.
   */
  transitionApplication(
    create: (current: Application) => Application | Promise<Application>,
    options: AgentApplicationTransitionOptions<Application, ExtensionEvent> = {},
  ): Promise<Application> {
    this.throwIfClosed();
    return this.state.run(async () => {
      this.assertIdle("Cannot replace the application while an operation is active");
      await this.recordCurrentSession();
      const previous = this.application;
      const next = await create(previous);
      if (next === previous) {
        throw new Error("Application transition must return a new instance");
      }
      if (options.preserveSession !== false && next.sessionId !== previous.sessionId) {
        await next.close();
        throw new Error(
          `Application transition changed session from "${previous.sessionId}" ` + `to "${next.sessionId}"`,
        );
      }
      await this.replaceApplication(next);
      const event = options.createEvent?.(next) ?? options.event;
      if (event !== undefined) this.eventQueue.push(event);
      return next;
    });
  }

  /** Emit a product event through the ordered workspace event channel. */
  emit(event: ExtensionEvent): void {
    this.throwIfClosed();
    this.eventQueue.push(event);
  }

  close(): Promise<void> {
    return (this.closePromise ??= this.closeOnce());
  }

  private async closeOnce(): Promise<void> {
    this.closed = true;
    const errors: unknown[] = [];
    const runStep = async (step: () => Promise<void> | void): Promise<void> => {
      try {
        await step();
      } catch (error) {
        errors.push(error);
      }
    };
    await runStep(() => this.state.close());
    await runStep(() => this.application.close());
    await runStep(() => this.eventRelay);
    await runStep(() => this.sessionCatalog.close());
    this.eventQueue.close();
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Agent workspace close failed");
  }

  private async replaceSession(next: Application, workspace: string, resumed: boolean): Promise<void> {
    const previousWorkspace = this.currentWorkspace;
    this.currentWorkspace = workspace;
    try {
      await this.replaceApplication(next, resumed);
    } catch (error) {
      this.currentWorkspace = previousWorkspace;
      throw error;
    }
  }

  private async replaceApplication(next: Application, resumed?: boolean): Promise<void> {
    try {
      await this.application.close();
      await this.eventRelay;
    } catch (error) {
      this.brokenError = error;
      try {
        await next.close();
      } catch (nextCloseError) {
        throw new AggregateError(
          [error, nextCloseError],
          "Failed to close previous and replacement applications during transition",
          { cause: error },
        );
      }
      throw error;
    }

    this.application = next;
    this.eventRelay = this.relayEvents(next);
    await this.recordCurrentSession();
    if (resumed !== undefined) {
      this.eventQueue.push({
        type: "session.changed",
        sessionId: next.sessionId,
        resumed,
      });
    }
  }

  private recordCurrentSession(application = this.application, workspace = this.workspace): Promise<void> {
    return this.sessionCatalog.record(application, workspace);
  }

  private listFamilySessions(): Promise<readonly SessionSummary[]> {
    return this.sessionCatalog.list(this.workspace);
  }

  private withSessionRecord(run: Run): Run {
    return this.sessionCatalog.track(run, () => (this.closed ? Promise.resolve() : this.recordCurrentSession()));
  }

  private async relayEvents(application: Application): Promise<void> {
    for await (const event of application.events) this.eventQueue.push(event);
  }

  private assertIdle(message: string): void {
    if (this.isRunning) throw new Error(message);
  }

  private throwIfClosed(): void {
    if (this.closed) throw new Error("Agent workspace is closed");
    if (this.brokenError !== undefined) {
      throw new Error("Agent workspace is unavailable after a failed application transition", {
        cause: this.brokenError,
      });
    }
  }
}

function isDroppableWorkspaceEvent<ApplicationEvent, ExtensionEvent>(
  value: AgentWorkspaceEvent<ApplicationEvent, ExtensionEvent>,
  custom: ((event: AgentWorkspaceEvent<ApplicationEvent, unknown>) => boolean) | undefined,
): boolean {
  if (custom !== undefined) return custom(value);
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { type?: unknown; event?: unknown };
  return (
    candidate.type === "run.event" &&
    typeof candidate.event === "object" &&
    candidate.event !== null &&
    isStreamingMayEvent(candidate.event as import("../core/index.js").MayEvent)
  );
}

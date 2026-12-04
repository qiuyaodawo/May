import { assembleApplication, type OpenedApplication, type ApplicationPluginScope } from "./application-assembly.js";
import { prepareInput, relayPermissionEvents } from "./application-events.js";
import { ApplicationReconfiguration } from "./application-reconfiguration.js";
import { ApplicationRunLifecycle } from "./application-run-lifecycle.js";
import {
  type ContextCompactionResult,
  type ContextCompactionStrategy,
  type ContextController,
  type ContextInspection,
} from "../context/index.js";
import {
  AsyncEventQueue,
  isStreamingMayEvent,
  omitUndefined,
  type RunHandle,
  type Tracer,
  type HookContext,
} from "../core/index.js";
import type { PluginHost, AnyPlugin, ServiceToken } from "../plugin/index.js";
import {
  type PermissionToolExecutor,
  type ApprovalDecision,
  type ApprovalDenialOptions,
  type ApprovalResolveOptions,
  type CreatePermissionRuleOptions,
  type PermissionCheck,
  type PersistentPermissionRule,
} from "../permissions/index.js";
import {
  type Session,
  type SessionContinueOptions,
  type SessionEvent,
  type SessionHistoryPage,
  type SessionHistoryQuery,
  type SessionBranchPosition,
  type SessionSteerOptions,
  type SessionSteeringInput,
  type SessionSubmitOptions,
} from "../session/index.js";

import type { SteerableAgentController } from "./controller.js";
import type { SkillSession } from "../skills/index.js";
import type { AgentApplicationEvent, AgentRun } from "./events.js";
import {
  startCompaction,
  awaitCompaction,
  assertCompactionAvailable,
  type ActiveCompaction,
  recordAutomaticCompaction,
  recordAutomaticCompactionFailure,
} from "./application-compaction.js";
import { latestRunFailed } from "./session-navigation.js";
export { contextBudgetFromModel, withDefaultCompactionThreshold } from "./compaction-controller.js";
import { applicationHooks, type InputHook } from "./hooks.js";
import { applicationServices } from "./plugins.js";

import type { AgentApplicationOptions, PluginUpdateOptions } from "./options.js";
export type { AgentApplicationOptions, AgentApplicationFork, AgentToolPresentation } from "./options.js";

/**
 * Reusable, headless lifecycle for one durable May agent session.
 * @public
 */
export class AgentApplication implements SteerableAgentController {
  /** @experimental */
  readonly events: AsyncIterable<AgentApplicationEvent>;
  /** @experimental */
  readonly sessionId: string;
  /** @experimental */
  readonly metadata: Readonly<Record<string, unknown>> | undefined;

  private readonly session: Session;
  private readonly permissions: PermissionToolExecutor;
  private contextController: ContextController | undefined;
  private readonly readCompactionStrategy: () => ContextCompactionStrategy | undefined;
  private readonly closeReason: string;
  private readonly tracer: Tracer | undefined;
  private readonly eventQueue = new AsyncEventQueue<AgentApplicationEvent>({
    maxBufferedValues: 1024,
    isDroppable: (value) => value.type === "run.event" && isStreamingMayEvent(value.event),
  });
  private readonly permissionRelay: Promise<void>;
  private readonly runs: ApplicationRunLifecycle;
  private readonly lifecycleController = new AbortController();
  private activeCompaction: ActiveCompaction | undefined;
  private starting = false;
  private closed = false;
  private stateRecordingClosed = false;
  private readonly pendingStateWrites = new Set<Promise<void>>();
  private closePromise: Promise<void> | undefined;
  private readonly reconfiguration: ApplicationReconfiguration;
  private readonly pluginHost: PluginHost;
  private readonly sessionScope: ApplicationPluginScope;

  private constructor(opened: OpenedApplication) {
    const {
      session,
      permissions,
      contextController,
      readCompactionStrategy,
      closeReason,
      tracer,
      pluginHost,
      sessionScope,
    } = opened;
    this.session = session;
    this.pluginHost = pluginHost;
    this.sessionScope = sessionScope;
    this.sessionId = session.id;
    this.metadata = session.metadata;
    this.permissions = permissions;
    this.contextController = contextController;
    this.readCompactionStrategy = readCompactionStrategy;
    this.closeReason = closeReason;
    this.tracer = tracer;
    this.events = this.eventQueue;
    this.permissionRelay = relayPermissionEvents(this.permissions, (event) => this.eventQueue.push(event));
    this.runs = new ApplicationRunLifecycle({
      session,
      scope: sessionScope,
      closeReason,
      isClosed: () => this.closed,
      throwIfClosed: () => this.throwIfClosed(),
      hookContext: (signal) => this.hookContext(signal),
      contextController: () => this.contextController,
      emit: (event) => this.eventQueue.push(event),
      pendingStateWrites: this.pendingStateWrites,
    });
    this.reconfiguration = new ApplicationReconfiguration(opened, {
      beforeChange: async (options) => {
        this.throwIfClosed();
        if (options.cancelActive === true) this.cancel("Plugin configuration is changing");
        await this.runs.currentStart;
        if (options.cancelActive === true) this.cancel("Plugin configuration is changing");
        await this.runs.current?.result.catch(() => undefined);
        await this.activeCompaction?.result.catch(() => undefined);
      },
      reconnectContext: () => {
        this.contextController?.setAutoCompactionSink?.(undefined);
        this.contextController?.setAutoCompactionFailureSink?.(undefined);
        this.contextController = opened.readContextController();
        this.connectCompactionSinks();
      },
      hookContext: () => this.hookContext(),
    });
  }

  /** @public */
  static async open(options: AgentApplicationOptions): Promise<AgentApplication> {
    if (options.session?.store === undefined) throw new TypeError("AgentApplication requires session.store");
    const settings = {
      ...options.session,
      ...options.runtime,
      ...options.context,
      ...options.permissions,
      ...options.tracing,
      ...omitUndefined({
        plugins: options.plugins?.items,
        pluginHookTimeoutMs: options.plugins?.hookTimeoutMs,
        onPluginHookError: options.plugins?.onHookError,
      }),
    };
    return assembleApplication(settings, (opened) => {
      const application = new AgentApplication(opened);
      return {
        application,
        stateRecordingClosed: () => application.stateRecordingClosed,
        activeRunScope: () => application.runs.activeScope,
        runStartBarrier: () => application.runs.startBarrier,
        emit: (event) => application.eventQueue.push(event),
        connectCompactionSinks: () => application.connectCompactionSinks(),
        hookContext: () => application.hookContext(),
        pendingStateWrites: application.pendingStateWrites,
        close: () => application.close(),
      };
    });
  }

  /** @experimental */
  get isRunning(): boolean {
    return (
      this.starting ||
      this.runs.starting !== undefined ||
      this.reconfiguration.active ||
      this.runs.current !== undefined ||
      this.activeCompaction !== undefined
    );
  }

  /** @experimental */
  get skills(): SkillSession | undefined {
    return this.sessionScope.provides(applicationServices.skills)
      ? this.sessionScope.get(applicationServices.skills)
      : undefined;
  }

  /**
   * Persist application-owned session memory; available during tool execution.
   * @experimental
   */
  recordState(key: string, value: unknown): Promise<void> {
    if (this.stateRecordingClosed) throw new Error("Agent application is closed");
    const writing = this.session.recordState(key, value);
    this.pendingStateWrites.add(writing);
    void writing.then(
      () => this.pendingStateWrites.delete(writing),
      () => this.pendingStateWrites.delete(writing),
    );
    return writing;
  }

  /** @public */
  submit(options: SessionSubmitOptions): Promise<AgentRun> {
    assertSessionInputOptions(options);
    let input: InputHook;
    return this.startRun(
      async () => {
        input = await this.prepareInput(
          omitUndefined({ input: options.input, inputId: options.inputId }),
          options.signal,
        );
        return this.session.submit({
          ...options,
          input: input.input,
          signal: this.hookContext(options.signal).signal,
          ...(input.inputId === undefined ? {} : { inputId: input.inputId }),
        });
      },
      (run) =>
        this.hookScope().observe(
          applicationHooks.inputSubmitted,
          { ...input, runId: run.id },
          this.hookContext(options.signal),
        ),
      options.signal,
    );
  }

  /** @experimental */
  async steer(options: SessionSteerOptions): Promise<SessionSteeringInput> {
    this.throwIfClosed();
    if (
      this.starting ||
      this.runs.starting !== undefined ||
      this.reconfiguration.active ||
      this.activeCompaction !== undefined
    )
      throw new Error("Cannot steer while an agent operation is starting or compacting context");
    const input = await this.prepareInput(
      omitUndefined({ input: options.input, steering: true, inputId: options.inputId }),
    );
    const result = await this.session.steer({
      ...options,
      input: input.input,
      ...(input.inputId === undefined ? {} : { inputId: input.inputId }),
    });
    await this.hookScope().observe(
      applicationHooks.inputSubmitted,
      { ...input, inputId: result.inputId },
      this.hookContext(),
    );
    return result;
  }

  /** @experimental */
  listSteeringInputs(): readonly SessionSteeringInput[] {
    return this.session.listSteeringInputs();
  }

  /** @experimental */
  cancelSteeringInputs(reason = "Cancelled by user"): Promise<void> {
    this.throwIfClosed();
    return this.session.cancelSteeringInputs(reason);
  }

  /** @experimental */
  startSteeringInput(
    inputId: string,
    options: Omit<SessionSubmitOptions, "input" | "inputId"> = {},
  ): Promise<AgentRun> {
    assertSessionInputOptions(options);
    return this.startRun(
      () => this.session.startSteeringInput(inputId, { ...options, signal: this.hookContext(options.signal).signal }),
      undefined,
      options.signal,
    );
  }

  /**
   * 在当前上下文中继续执行，沿用运行互斥和保存流程。
   * @experimental
   */
  continue(options: SessionContinueOptions = {}): Promise<AgentRun> {
    assertSessionInputOptions(options);
    return this.startRun(
      () => this.session.continue({ ...options, signal: this.hookContext(options.signal).signal }),
      undefined,
      options.signal,
    );
  }

  /** @experimental */
  listRecoveries() {
    return this.session.listRecoveries();
  }

  /** @experimental */
  async activateSkill(name: string) {
    this.throwIfClosed();
    if (this.isRunning) throw new Error("Cannot activate a skill while an operation is active");
    if (!this.skills) throw new Error("Skills are disabled");
    this.starting = true;
    try {
      return await this.skills.activate(name);
    } finally {
      this.starting = false;
    }
  }

  /** @experimental */
  async resolveRecovery(id: string, finding: string): Promise<void> {
    this.throwIfClosed();
    if (this.isRunning) throw new Error("Cannot resolve recovery while an operation is active");
    const result = await this.sessionScope.transform(
      applicationHooks.recoveryBefore,
      { id, finding },
      this.hookContext(),
    );
    if (result.id !== id) throw new Error("Recovery identity cannot be changed by a Hook");
    await this.session.resolveRecovery(result.id, result.finding);
    await this.sessionScope.observe(applicationHooks.recoveryResolved, result, this.hookContext());
  }

  /**
   * Retry the latest failed run without adding another user message.
   * @experimental
   */
  retry(): Promise<AgentRun> {
    return this.startRun(async () => {
      if (!latestRunFailed(await this.session.history())) {
        throw new Error("The latest run did not fail; there is nothing to retry");
      }
      return this.session.continue({ signal: this.hookContext().signal });
    });
  }

  private async startRun(
    start: () => Promise<RunHandle>,
    afterStart?: (run: RunHandle) => Promise<void>,
    signal?: AbortSignal,
  ): Promise<AgentRun> {
    this.throwIfClosed();
    if (this.reconfiguration.failure !== undefined)
      throw new Error("Plugin configuration is unavailable; update plugins before starting a Run", {
        cause: this.reconfiguration.failure,
      });
    if (this.isRunning) throw new Error("An agent operation is already active");

    return this.runs.start(start, afterStart, signal);
  }

  /** @experimental */
  getService<T>(service: ServiceToken<T>): T {
    this.throwIfClosed();
    return this.hookScope().get(service);
  }

  /** @experimental */
  getOptionalService<T>(service: ServiceToken<T>): T | undefined {
    this.throwIfClosed();
    const scope = this.hookScope();
    return scope.provides(service) ? scope.get(service) : undefined;
  }

  /** @experimental */
  updatePlugins(plugins: readonly AnyPlugin[], options: PluginUpdateOptions = {}): Promise<void> {
    this.throwIfClosed();
    return this.reconfiguration.update(plugins, options);
  }

  private async prepareInput(value: InputHook, signal?: AbortSignal): Promise<InputHook> {
    return prepareInput(
      value,
      () => this.hookScope(),
      () => this.hookContext(signal),
    );
  }

  private hookScope(): ApplicationPluginScope {
    return this.runs.activeScope ?? this.sessionScope;
  }

  private hookContext(signal = new AbortController().signal): HookContext {
    return omitUndefined({
      signal: AbortSignal.any([
        signal,
        this.lifecycleController.signal,
        ...(this.runs.starting === undefined ? [] : [this.runs.starting.signal]),
      ]),
      sessionId: this.sessionId,
      runId: this.runs.current?.id,
    });
  }

  private connectCompactionSinks(): void {
    this.contextController?.setAutoCompactionSink?.((result, options) =>
      recordAutomaticCompaction(
        result,
        options,
        this.session,
        () => this.contextController,
        () => this.hookScope(),
        () => this.hookContext(options.signal),
        (event) => this.eventQueue.push(event),
      ),
    );
    this.contextController?.setAutoCompactionFailureSink?.((failure) =>
      recordAutomaticCompactionFailure(failure, this.hookScope(), this.hookContext(), (event) =>
        this.eventQueue.push(event),
      ),
    );
  }

  /** @experimental */
  cancel(reason = "Cancelled by user"): boolean {
    if (this.runs.cancel(reason)) return true;
    if (this.activeCompaction !== undefined) {
      this.activeCompaction.controller.abort(reason);
      return true;
    }
    return false;
  }

  /** @experimental */
  resolveApproval(
    requestId: string,
    decision: ApprovalDecision,
    options?: ApprovalResolveOptions | ApprovalDenialOptions,
  ): Promise<boolean> {
    this.throwIfClosed();
    return this.permissions.resolve(requestId, decision, options);
  }

  /** @experimental */
  listPermissionRules(scopeId?: string): Promise<readonly PersistentPermissionRule[]> {
    this.throwIfClosed();
    return this.permissions.listRules(scopeId);
  }

  /** @experimental */
  createPermissionRule(
    check: PermissionCheck,
    options: CreatePermissionRuleOptions,
  ): Promise<PersistentPermissionRule> {
    this.throwIfClosed();
    return this.permissions.createRule(check, options);
  }

  /** @experimental */
  createPermissionRuleFrom(sourceId: string, options: CreatePermissionRuleOptions): Promise<PersistentPermissionRule> {
    this.throwIfClosed();
    return this.permissions.createRuleFrom(sourceId, options);
  }

  /** @experimental */
  revokePermissionRule(id: string): Promise<boolean> {
    this.throwIfClosed();
    return this.permissions.revokeRule(id);
  }

  /** @public */
  history(): Promise<readonly SessionEvent[]> {
    return this.session.history();
  }

  /** @experimental */
  branchPositions(): Promise<readonly SessionBranchPosition[]> {
    return this.session.branchPositions();
  }

  /** @experimental */
  async saveBranchPosition(
    runId: string,
    options: import("../session/index.js").SessionBranchCompletionOptions = {},
  ): Promise<void> {
    if (this.isRunning) throw new Error("Branch positions require a settled application Run");
    await Promise.all(this.pendingStateWrites);
    await this.session.saveBranchPosition(runId, options);
  }

  /** @experimental */
  queryHistory(query: SessionHistoryQuery = {}): Promise<SessionHistoryPage> {
    return this.session.queryHistory(query);
  }

  /** @experimental */
  listModelRequests(options: { afterSeq?: number; limit?: number } = {}) {
    return this.session.listModelRequests(options);
  }

  /** @experimental */
  getModelRequest(modelCallId: string) {
    return this.session.getModelRequest(modelCallId);
  }

  /** @experimental */
  async inspectContext(): Promise<ContextInspection | undefined> {
    this.throwIfClosed();
    return this.contextController?.inspect();
  }

  /** @experimental */
  async compactContext(strategy = this.readCompactionStrategy()): Promise<ContextCompactionResult> {
    this.throwIfClosed();
    const controller = this.contextController;
    assertCompactionAvailable(this.isRunning, controller);

    const active = startCompaction(
      strategy,
      this.session,
      this.sessionScope,
      (signal) => this.hookContext(signal),
      () => controller,
      this.tracer,
    );
    this.activeCompaction = active;
    return awaitCompaction(active, () => {
      if (this.activeCompaction === active) this.activeCompaction = undefined;
    });
  }

  /** @public */
  close(): Promise<void> {
    this.closePromise ??= this.closeOnce();
    return this.closePromise;
  }

  private async closeOnce(): Promise<void> {
    this.closed = true;
    const errors: unknown[] = [];
    const cleanup = async (operation: () => void | Promise<void>) => {
      try {
        await operation();
      } catch (error) {
        errors.push(error);
      }
    };
    try {
      await cleanup(() =>
        this.sessionScope.observe(applicationHooks.beforeClose, { sessionId: this.sessionId }, this.hookContext()),
      );
      this.lifecycleController.abort(this.closeReason);
      await this.runs.cancelAndWait();
      const compaction = this.activeCompaction;
      compaction?.controller.abort(this.closeReason);
      await compaction?.result.catch(() => undefined);
      await cleanup(() => this.permissions.close(this.closeReason));
      await cleanup(() => this.runs.drain());
      await cleanup(() => this.permissionRelay);
      await cleanup(() => this.reconfiguration.drain());
      await cleanup(() => this.session.closeRuntime());
      await cleanup(() =>
        this.sessionScope.observe(applicationHooks.closed, { sessionId: this.sessionId }, this.hookContext()),
      );
      await cleanup(() => this.pluginHost.close());
    } finally {
      this.stateRecordingClosed = true;
      const stateWrites = await Promise.allSettled(this.pendingStateWrites);
      for (const result of stateWrites) if (result.status === "rejected") errors.push(result.reason);
      this.contextController?.setAutoCompactionSink?.(undefined);
      this.contextController?.setAutoCompactionFailureSink?.(undefined);
      this.eventQueue.close();
    }
    if (errors.length > 0) throw new AggregateError(errors, "Agent application cleanup failed");
  }

  private throwIfClosed(): void {
    if (this.closed) throw new Error("Agent application is closed");
  }
}

function assertSessionInputOptions(options: { readonly stepInputSource?: unknown }): void {
  if (options.stepInputSource !== undefined)
    throw new TypeError("Session manages step input through steer(); custom stepInputSource is unsupported");
}

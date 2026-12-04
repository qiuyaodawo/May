import { randomUUID } from "node:crypto";
import type { ContextController } from "../context/index.js";
import { omitUndefined, type HookContext, type RunHandle } from "../core/index.js";
import type { Session } from "../session/index.js";
import type { ApplicationPluginScope } from "./application-assembly.js";
import { relayRunEvents } from "./application-events.js";
import type { AgentApplicationEvent, AgentRun } from "./events.js";

function deferred() {
  let resolve = () => {};
  let reject = (_error: unknown) => {};
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

interface ApplicationRunOptions {
  readonly scope: ApplicationPluginScope;
  readonly session: Session;
  readonly closeReason: string;
  readonly isClosed: () => boolean;
  readonly throwIfClosed: () => void;
  readonly hookContext: (signal?: AbortSignal) => HookContext;
  readonly contextController: () => ContextController | undefined;
  readonly emit: (event: AgentApplicationEvent) => void;
  readonly pendingStateWrites: ReadonlySet<Promise<void>>;
}

export class ApplicationRunLifecycle {
  private readonly relays = new Set<Promise<void>>();
  private startingRun: RunHandle | undefined;
  starting: AbortController | undefined;
  current: AgentRun | undefined;
  currentStart: Promise<void> | undefined;
  startBarrier: Promise<void> | undefined;
  activeScope: ApplicationPluginScope | undefined;

  constructor(private readonly options: ApplicationRunOptions) {}

  cancel(reason: string): boolean {
    if (this.starting !== undefined) {
      this.starting.abort(new Error(reason));
      this.startingRun?.cancel(reason);
      return true;
    }
    if (this.current === undefined) return false;
    this.current.cancel(reason);
    return true;
  }

  async cancelAndWait(): Promise<void> {
    const reason = this.options.closeReason;
    this.startingRun?.cancel(reason);
    await this.startingRun?.result.catch(() => undefined);
    const active = this.current;
    active?.cancel(reason);
    await active?.result.catch(() => undefined);
  }

  async drain(): Promise<void> {
    await Promise.all([...this.relays]);
  }

  async start(
    startRun: () => Promise<RunHandle>,
    afterStart?: (run: RunHandle) => Promise<void>,
    signal?: AbortSignal,
  ): Promise<AgentRun> {
    this.starting = new AbortController();
    const started = deferred();
    this.currentStart = started.promise;
    const barrier = afterStart === undefined ? undefined : deferred();
    this.startBarrier = barrier?.promise;
    if (barrier !== undefined) void barrier.promise.catch(() => undefined);

    const options = this.options;
    let runScope: ApplicationPluginScope | undefined;
    let acquiredRun: RunHandle | undefined;
    try {
      const scope = await options.scope.createScope("run", {
        id: `run-${randomUUID()}`,
        signal: options.hookContext(signal).signal,
      });
      runScope = scope;
      this.activeScope = scope;
      const run = await startRun();
      acquiredRun = run;
      this.startingRun = run;
      await afterStart?.(run);
      barrier?.resolve();
      this.startBarrier = undefined;
      if (options.isClosed()) {
        run.cancel(options.closeReason);
        await run.result.catch(() => undefined);
        options.throwIfClosed();
      }
      const relay = relayRunEvents(run.events, options.contextController, options.emit);
      this.relays.add(relay);
      const releaseRelay = () => this.relays.delete(relay);
      void relay.then(releaseRelay, releaseRelay);

      const result = scope
        .use(() => relay.then(() => run.result), { cancel: () => run.cancel("Plugin configuration is changing") })
        .finally(async () => {
          if (this.activeScope === scope) this.activeScope = undefined;
          await scope.close();
          await Promise.all(options.pendingStateWrites);
        })
        .then(async (value) => {
          await options.session.saveBranchPosition(run.id);
          return value;
        });
      const wrapped: AgentRun = {
        id: run.id,
        result,
        ...omitUndefined({ traceContext: run.traceContext }),
        cancel: (reason?: string) => run.cancel(reason),
      };
      this.current = wrapped;
      const releaseRun = () => {
        if (this.current === wrapped) this.current = undefined;
      };
      void result.then(releaseRun, releaseRun);
      void result.catch(() => undefined);
      return wrapped;
    } catch (error) {
      barrier?.reject(error);
      this.startBarrier = undefined;
      acquiredRun?.cancel("Agent Run initialization failed");
      await acquiredRun?.result.catch(() => undefined);
      if (this.activeScope === runScope) this.activeScope = undefined;
      try {
        await runScope?.close();
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], "Agent Run initialization and cleanup failed", {
          cause: error,
        });
      }
      options.throwIfClosed();
      throw error;
    } finally {
      this.startingRun = undefined;
      this.starting = undefined;
      started.resolve();
      this.currentStart = undefined;
    }
  }
}

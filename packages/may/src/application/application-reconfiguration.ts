import type { HookContext } from "../core/index.js";
import type { AnyPlugin } from "../plugin/index.js";
import { applicationHooks } from "./hooks.js";
import type { OpenedApplication } from "./application-assembly.js";
import type { PluginUpdateOptions } from "./options.js";

interface ReconfigurationHooks {
  readonly beforeChange: (options: PluginUpdateOptions) => Promise<void>;
  readonly reconnectContext: () => void;
  readonly hookContext: () => HookContext;
}

export class ApplicationReconfiguration {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  failure: unknown;

  constructor(
    private readonly opened: OpenedApplication,
    private readonly hooks: ReconfigurationHooks,
  ) {}

  get active(): boolean {
    return this.pending > 0;
  }

  drain(): Promise<void> {
    return this.tail;
  }

  update(plugins: readonly AnyPlugin[], options: PluginUpdateOptions): Promise<void> {
    this.pending++;
    const operation = this.tail.then(() => this.replace(plugins, options));
    const release = () => {
      this.pending--;
    };
    this.tail = operation.then(release, release);
    return operation;
  }

  private async replace(plugins: readonly AnyPlugin[], options: PluginUpdateOptions): Promise<void> {
    await this.hooks.beforeChange(options);
    const { session, sessionScope, applicationScope, createRuntime, validatePlugins, reconfigurePlugins } = this.opened;
    let reconfigured = false;
    try {
      validatePlugins(plugins);
      reconfigured = true;
      await session.suspendRuntime();
      const state = await session.getRuntimeInfo();
      await reconfigurePlugins(plugins, options);
      const replacement = await createRuntime(state.messages, state.info);
      await session.replaceRuntime(replacement);
      this.hooks.reconnectContext();
      await sessionScope.observe(applicationHooks.created, { sessionId: session.id }, this.hooks.hookContext());
      this.opened.validateToolCatalog();
      this.failure = undefined;
    } catch (error) {
      if (reconfigured || !applicationScope.isReady || !sessionScope.isReady) this.failure = error;
      throw error;
    }
  }
}

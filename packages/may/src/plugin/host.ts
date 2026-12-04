import { AsyncStateSerializer, type HookContext, type HookDefinition, type HookDispatcher } from "../core/index.js";
import { satisfies } from "semver";
import { PluginHookDispatcher, type ResolvedPluginHostOptions } from "./hook-dispatcher.js";
import { HookRegistry, orderHandlers, withDeadline } from "./hooks.js";
import { createPluginContext, type PluginInstance } from "./plugin-context-factory.js";
import { preparePluginDefinitions, replacePluginScopes } from "./reconfiguration.js";
import { StateStore } from "./state.js";
import type {
  AnyPlugin,
  Disposer,
  PluginChangeOptions,
  PluginHostOptions,
  PluginOperationOptions,
  PluginScope,
  PluginScopeOptions,
  PluginStateSnapshot,
  ServiceBinding,
  ServiceToken,
} from "./types.js";
import { pluginScope, scopeIndex, snapshotPlugin, validateGraph } from "./validation.js";

interface Operation {
  readonly pending: Promise<unknown>;
  readonly cancel?: Disposer;
}

/** @experimental */
export class PluginHost implements HookDispatcher {
  readonly kind: PluginScope;
  readonly id: string;
  private definitions: readonly AnyPlugin[];
  private ordered: readonly AnyPlugin[];
  private readonly bindingTemplates: readonly ServiceBinding[];
  private readonly instances: PluginInstance[] = [];
  private readonly services = new Map<string, ServiceBinding>();
  private readonly children = new Set<PluginHost>();
  private readonly registry = new HookRegistry();
  private readonly controller = new AbortController();
  private readonly active = new Set<Operation>();
  private readonly stateStore: StateStore;
  private readonly hookDispatcher: PluginHookDispatcher;
  private closed = false;
  private ready = false;
  private changing = false;
  private changeCount = 0;
  private readonly changes = new AsyncStateSerializer();
  private closeResult: Promise<void> | undefined;
  private initializationSignal: AbortSignal | undefined;

  private constructor(
    private readonly options: ResolvedPluginHostOptions,
    kind: PluginScope,
    id: string,
    private readonly parent?: PluginHost,
    scopeOptions?: PluginScopeOptions,
  ) {
    this.kind = kind;
    this.id = id;
    this.initializationSignal = scopeOptions?.signal;
    this.definitions = parent?.definitions ?? options.plugins.map(snapshotPlugin);
    this.bindingTemplates = [...(parent?.bindingTemplates ?? options.services), ...(scopeOptions?.services ?? [])].map(
      (binding) => Object.freeze({ ...binding }),
    );
    this.ordered = validateGraph(this.definitions, this.bindingTemplates, options.hooks);
    this.hookDispatcher = new PluginHookDispatcher(
      options,
      (name) => this.handlers(name),
      (pending, cancel) => this.track(pending, cancel),
      (operation) => this.dispatch(operation),
    );
    this.stateStore = new StateStore(
      scopeOptions?.state ?? (parent ? {} : (options.state ?? {})),
      scopeOptions?.onStateChange ?? (parent ? undefined : options.onStateChange),
    );
  }

  static async create(options: PluginHostOptions): Promise<PluginHost> {
    const timeout = options.timeoutMs ?? 30_000;
    if (!Number.isFinite(timeout) || timeout <= 0) throw new Error("Plugin timeoutMs must be positive and finite");
    const host = new PluginHost(
      Object.freeze({
        ...options,
        timeoutMs: timeout,
        plugins: Object.freeze([...options.plugins]),
        hooks: Object.freeze([...(options.hooks ?? [])]),
        services: Object.freeze((options.services ?? []).map((binding) => Object.freeze({ ...binding }))),
      }),
      "host",
      "host",
    );
    options.signal?.throwIfAborted();
    await host.start();
    const { signal } = options;
    if (signal) {
      const onAbort = (): void => {
        host.controller.abort(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      host.externalCleanup = () => signal.removeEventListener("abort", onAbort);
    }
    return host;
  }

  private externalCleanup: Disposer | undefined;

  get plugins(): readonly AnyPlugin[] {
    return [...this.definitions];
  }

  get isReady(): boolean {
    return this.chain().every((scope) => scope.ready && !scope.closed && !scope.changing && !scope.signal.aborted);
  }

  get signal(): AbortSignal {
    const signals = this.chain().map((scope) => scope.controller.signal);
    if (this.options.signal) signals.push(this.options.signal);
    return AbortSignal.any(signals);
  }

  async createScope(kind: Exclude<PluginScope, "host">, options: PluginScopeOptions): Promise<PluginHost> {
    this.assertReady();
    this.assertNotChanging();
    if (scopeIndex(kind) !== scopeIndex(this.kind) + 1) {
      throw new Error(`Scope ${kind} must follow ${this.kind}`);
    }
    if (!options.id.trim()) throw new Error("Scope id must not be empty");
    for (const child of this.children) {
      if (!child.closed && child.id === options.id) throw new Error(`Duplicate ${kind} scope id: ${options.id}`);
    }
    const child = new PluginHost(this.options, kind, options.id, this, options);
    this.children.add(child);
    try {
      await this.use(() => child.start(), {
        cancel: () => {
          child.controller.abort(new Error("Scope creation cancelled"));
        },
      });
      return child;
    } catch (error) {
      this.children.delete(child);
      throw error;
    }
  }

  provides(service: ServiceToken): boolean {
    return this.find(service) !== undefined;
  }

  get<T>(service: ServiceToken<T>): T {
    this.assertReady();
    const binding = this.find(service);
    if (!binding) throw new Error(`Service ${service.id} is not ready in ${this.kind} scope ${this.id}`);
    return binding.value as T;
  }

  snapshotState(): PluginStateSnapshot {
    return this.stateStore.snapshot();
  }

  async use<T>(operation: () => T | Promise<T>, options: PluginOperationOptions = {}): Promise<T> {
    const chain = this.chain();
    for (const scope of chain) {
      scope.assertReady();
      scope.assertNotChanging();
    }
    const pending = Promise.resolve().then(operation);
    const entry: Operation = { pending, ...options };
    for (const scope of chain) scope.active.add(entry);
    try {
      return await pending;
    } finally {
      for (const scope of chain) scope.active.delete(entry);
    }
  }

  transform<T>(hook: HookDefinition<T>, value: T, context: HookContext): Promise<T> {
    return this.hookDispatcher.transform(hook, value, context);
  }

  observe<T>(hook: HookDefinition<T>, value: T, context: HookContext): Promise<void> {
    return this.hookDispatcher.observe(hook, value, context);
  }

  replacePlugins(plugins: readonly AnyPlugin[], options: PluginChangeOptions = {}): Promise<void> {
    return this.enqueueChange(() => plugins, options);
  }

  validatePlugins(plugins: readonly AnyPlugin[]): void {
    if (this.closed) throw new Error(`Plugin scope ${this.id} is closed`);
    this.signal.throwIfAborted();
    this.prepareChange(plugins);
  }

  replace(plugin: AnyPlugin, options: PluginChangeOptions = {}): Promise<void> {
    return this.enqueueChange(() => {
      const index = this.definitions.findIndex((entry) => entry.id === plugin.id);
      const next = [...this.definitions];
      if (index < 0) next.push(plugin);
      else next[index] = plugin;
      return next;
    }, options);
  }

  remove(id: string, options: PluginChangeOptions = {}): Promise<void> {
    return this.enqueueChange(() => {
      if (!this.definitions.some((plugin) => plugin.id === id)) throw new Error(`Unknown plugin: ${id}`);
      const removed = new Set([id]);
      let updated = true;
      while (updated) {
        updated = false;
        const services = new Set(
          this.definitions
            .filter((plugin) => removed.has(plugin.id))
            .flatMap((plugin) => (plugin.provides ?? []).map((token) => `${token.scope}:${token.id}`)),
        );
        for (const plugin of this.definitions) {
          if (
            !removed.has(plugin.id) &&
            (plugin.requires ?? []).some(({ service }) => services.has(`${service.scope}:${service.id}`))
          ) {
            removed.add(plugin.id);
            updated = true;
          }
        }
      }
      return this.definitions.filter((plugin) => !removed.has(plugin.id));
    }, options);
  }

  updateConfig(id: string, config: unknown, options: PluginChangeOptions = {}): Promise<void> {
    return this.enqueueChange(() => {
      if (!this.definitions.some((plugin) => plugin.id === id)) throw new Error(`Unknown plugin: ${id}`);
      return this.definitions.map((plugin) => (plugin.id === id ? { ...plugin, config } : plugin));
    }, options);
  }

  close(): Promise<void> {
    if (this.closeResult) return this.closeResult;
    this.closed = true;
    this.ready = false;
    this.controller.abort(new Error(`Plugin scope ${this.id} closed`));
    this.closeResult = this.finishClose();
    return this.closeResult;
  }

  private async finishClose(): Promise<void> {
    const errors: unknown[] = [];
    try {
      await this.cancelActive();
    } catch (error) {
      errors.push(error);
    }
    for (const child of [...this.children].reverse()) {
      try {
        await child.close();
      } catch (error) {
        errors.push(error);
      }
    }
    await this.idle();
    await this.changes.idle();
    this.stateStore.pauseWrites();
    try {
      await this.stateStore.settled();
    } catch (error) {
      errors.push(error);
    }
    try {
      await this.stop();
    } catch (error) {
      errors.push(error);
    }
    await this.externalCleanup?.();
    this.parent?.children.delete(this);
    if (errors.length) throw new AggregateError(errors, `Failed to close plugin scope ${this.id}`);
  }

  private async start(): Promise<void> {
    AbortSignal.any([this.signal, ...(this.initializationSignal ? [this.initializationSignal] : [])]).throwIfAborted();
    this.ready = false;
    for (const binding of this.bindingTemplates) {
      if (binding.service.scope === this.kind) this.services.set(binding.service.id, binding);
    }
    const local = this.ordered.filter((plugin) => pluginScope(plugin) === this.kind);
    try {
      for (const plugin of local) await this.stateStore.prepare(plugin);
      this.stateStore.resumeWrites();
      for (const plugin of local) await this.startPlugin(plugin);
      this.signal.throwIfAborted();
      this.ready = true;
      this.initializationSignal = undefined;
    } catch (error) {
      await this.cancelActive();
      await this.idle();
      try {
        await this.stop();
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], `Plugin initialization and cleanup failed in scope ${this.id}`, {
          cause: error,
        });
      }
      throw error;
    }
  }

  private async startPlugin(plugin: AnyPlugin): Promise<void> {
    const instance: PluginInstance = { definition: plugin, controller: new AbortController(), disposers: [] };
    this.instances.push(instance);
    try {
      await withDeadline(
        async (signal) => {
          const context = createPluginContext(instance, signal, {
            kind: this.kind,
            id: this.id,
            stateStore: this.stateStore,
            services: this.services,
            registry: this.registry,
            hookDispatcher: this.hookDispatcher,
            canReportHookError: this.options.onHookError !== undefined,
            lifetime: () => this.signal,
            pluginOrder: () => this.definitions.indexOf(plugin),
            find: (service, version) => this.find(service, version),
          });
          const dispose = await plugin.setup(context);
          if (dispose !== undefined && typeof dispose !== "function")
            throw new TypeError(`Plugin ${plugin.id} setup must return a cleanup function or undefined`);
          if (dispose) instance.disposers.push(dispose);
        },
        AbortSignal.any([
          this.signal,
          instance.controller.signal,
          ...(this.initializationSignal ? [this.initializationSignal] : []),
        ]),
        this.options.timeoutMs,
        `Plugin ${plugin.id} setup`,
        (task, cancel) => this.track(task, cancel),
      );
      for (const token of plugin.provides ?? []) {
        if (!this.services.has(token.id)) throw new Error(`Plugin ${plugin.id} did not initialize service ${token.id}`);
      }
    } catch (error) {
      instance.controller.abort(error);
      throw new Error(`Plugin ${plugin.id} initialization failed`, { cause: error });
    }
  }

  private async stop(): Promise<void> {
    const errors: unknown[] = [];
    for (const instance of this.instances.splice(0).reverse()) {
      instance.controller.abort(new Error(`Plugin ${instance.definition.id} unloaded`));
      for (const dispose of instance.disposers.reverse()) {
        try {
          await dispose();
        } catch (error) {
          errors.push(new Error(`Plugin ${instance.definition.id} cleanup failed`, { cause: error }));
        }
      }
    }
    this.services.clear();
    this.ready = false;
    if (errors.length) throw new AggregateError(errors, `Plugin cleanup failed in scope ${this.id}`);
  }

  private find(service: ServiceToken, version = service.version): ServiceBinding | undefined {
    const scope = this.chain().find((candidate) => candidate.kind === service.scope);
    const binding = scope?.services.get(service.id);
    if (!binding) return undefined;
    if (!satisfies(binding.service.version, version)) throw new Error(`Incompatible service token ${service.id}`);
    return binding;
  }

  private chain(): PluginHost[] {
    return this.parent ? [...this.parent.chain(), this] : [this];
  }

  private handlers(name: string) {
    for (const scope of this.chain()) scope.assertReady();
    return orderHandlers(this.chain().flatMap((scope) => scope.registry.forHook(name)));
  }

  private assertReady(): void {
    if (this.closed) throw new Error(`Plugin scope ${this.id} is closed`);
    this.signal.throwIfAborted();
    if (!this.ready) throw new Error(`Plugin scope ${this.id} is not ready`);
  }

  private assertNotChanging(): void {
    if (this.changing || this.changeCount) throw new Error(`Plugin scope ${this.id} is changing`);
  }

  private track(pending: Promise<unknown>, cancel: Disposer): void {
    const operation = { pending, cancel };
    for (const scope of this.chain()) scope.active.add(operation);
    void pending.then(
      () => this.untrack(operation),
      () => this.untrack(operation),
    );
  }

  private dispatch<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const cancellation = new AbortController();
    const pending = Promise.resolve().then(() => operation(cancellation.signal));
    this.track(pending, () => cancellation.abort(new Error(`Hook dispatch cancelled in scope ${this.id}`)));
    return pending;
  }

  private untrack(operation: Operation): void {
    for (const scope of this.chain()) scope.active.delete(operation);
  }

  private async idle(): Promise<void> {
    while (this.active.size) await Promise.allSettled([...this.active].map(({ pending }) => pending));
  }

  private async cancelActive(): Promise<void> {
    const errors: unknown[] = [];
    for (const { cancel } of [...this.active]) {
      try {
        await cancel?.();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, `Cancellation failed in plugin scope ${this.id}`);
  }

  private descendants(): PluginHost[] {
    return [this, ...[...this.children].flatMap((child) => child.descendants())];
  }

  private prepareChange(next: readonly AnyPlugin[]) {
    const plugins = preparePluginDefinitions(next, this.definitions, this.kind, this.id);
    return this.descendants().map((scope) => {
      const ordered = validateGraph(plugins, scope.bindingTemplates, this.options.hooks);
      return {
        get closed() {
          return scope.closed;
        },
        setChanging: (changing: boolean) => {
          scope.changing = changing;
        },
        pauseWrites: () => scope.stateStore.pauseWrites(),
        writesSettled: () => scope.stateStore.settled(),
        waitForClose: () => scope.closeResult,
        stop: () => scope.stop(),
        start: () => {
          scope.definitions = plugins;
          scope.ordered = ordered;
          return scope.start();
        },
      };
    });
  }

  private get changeQueue(): AsyncStateSerializer {
    return this.parent?.changeQueue ?? this.changes;
  }

  private enqueueChange(create: () => readonly AnyPlugin[], options: PluginChangeOptions): Promise<void> {
    if (this.closed) throw new Error(`Plugin scope ${this.id} is closed`);
    this.signal.throwIfAborted();
    this.changeCount++;
    const operation = this.changeQueue.run(() => {
      const assertOpen = () => {
        if (this.closed) throw new Error(`Plugin scope ${this.id} is closed`);
      };
      assertOpen();
      return replacePluginScopes(
        this.prepareChange(create()),
        async () => {
          if (options.cancelActive) await this.cancelActive();
          await this.idle();
        },
        assertOpen,
      );
    });
    return operation.finally(() => {
      this.changeCount--;
    });
  }
}

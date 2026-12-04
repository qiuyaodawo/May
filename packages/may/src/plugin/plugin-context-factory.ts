import type { PluginHookDispatcher } from "./hook-dispatcher.js";
import { immutable, type HookRegistry } from "./hooks.js";
import type { StateStore } from "./state.js";
import type { AnyPlugin, Disposer, PluginContext, PluginScope, ServiceBinding, ServiceToken } from "./types.js";

export interface PluginInstance {
  readonly definition: AnyPlugin;
  readonly controller: AbortController;
  readonly disposers: Disposer[];
}

interface PluginContextOptions {
  readonly kind: PluginScope;
  readonly id: string;
  readonly stateStore: StateStore;
  readonly services: Map<string, ServiceBinding>;
  readonly registry: HookRegistry;
  readonly hookDispatcher: PluginHookDispatcher;
  readonly canReportHookError: boolean;
  lifetime(): AbortSignal;
  pluginOrder(): number;
  find(service: ServiceToken, version: string): ServiceBinding | undefined;
}

export function createPluginContext(
  instance: PluginInstance,
  signal: AbortSignal,
  scope: PluginContextOptions,
): PluginContext {
  const plugin = instance.definition;
  const assertActive = (): void => {
    scope.lifetime().throwIfAborted();
    instance.controller.signal.throwIfAborted();
  };
  const declared = (service: ServiceToken, optional: boolean) => {
    const entries = optional ? (plugin.optional ?? []) : [...(plugin.requires ?? []), ...(plugin.optional ?? [])];
    const dependency = entries.find(
      (dependency) => dependency.service.id === service.id && dependency.service.scope === service.scope,
    );
    if (!dependency) {
      throw new Error(`Plugin ${plugin.id} did not declare dependency ${service.id}`);
    }
    return dependency;
  };
  return {
    pluginId: plugin.id,
    pluginOrder: scope.pluginOrder(),
    scope: scope.kind,
    scopeId: scope.id,
    config: immutable(plugin.config),
    signal,
    state: scope.stateStore.forPlugin(plugin, assertActive),
    get: <T>(service: ServiceToken<T>): T => {
      assertActive();
      const dependency = declared(service, false);
      const binding = scope.find(service, dependency.version ?? dependency.service.version);
      if (!binding) throw new Error(`Dependency ${service.id} is not ready for ${plugin.id}`);
      return binding.value as T;
    },
    optional: <T>(service: ServiceToken<T>): T | undefined => {
      assertActive();
      const dependency = declared(service, true);
      return scope.find(service, dependency.version ?? dependency.service.version)?.value as T | undefined;
    },
    provide: <T>(service: ServiceToken<T>, value: T): void => {
      assertActive();
      const token = (plugin.provides ?? []).find((candidate) => candidate.id === service.id);
      if (!token || token !== service)
        throw new Error(`Plugin ${plugin.id} did not declare provided service ${service.id}`);
      if (scope.services.has(service.id)) throw new Error(`Service ${service.id} is already registered`);
      if (value === undefined || value === null) throw new Error(`Service ${service.id} must provide an instance`);
      scope.services.set(service.id, { service, value });
      instance.disposers.push(() => {
        scope.services.delete(service.id);
      });
    },
    on: (hook, handler, options = {}): Disposer => {
      assertActive();
      const canonical = scope.hookDispatcher.resolveHook(hook, hook.kind);
      const failure = options.failure ?? canonical.failure;
      if (canonical.kind === "transform" && failure === "isolate")
        throw new Error(`Transformation hook ${hook.name} cannot isolate failures`);
      if (failure === "isolate" && !scope.canReportHookError)
        throw new Error(`Hook ${hook.name} isolation requires onHookError`);
      const unsubscribe = scope.registry.add(
        plugin.id,
        scope.pluginOrder(),
        hook,
        handler,
        options,
        AbortSignal.any([scope.lifetime(), instance.controller.signal]),
      );
      instance.disposers.push(unsubscribe);
      return unsubscribe;
    },
    defer: (cleanup): void => {
      if (typeof cleanup !== "function") throw new TypeError(`Plugin ${plugin.id} cleanup must be a function`);
      instance.disposers.push(cleanup);
    },
  };
}

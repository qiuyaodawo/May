import type { AnyPlugin, PluginScope } from "./types.js";
import { pluginScope, pluginSource, scopeIndex, snapshotPlugin } from "./validation.js";

export function preparePluginDefinitions(
  next: readonly AnyPlugin[],
  previous: readonly AnyPlugin[],
  kind: PluginScope,
  id: string,
): readonly AnyPlugin[] {
  const isAncestor = (plugin: AnyPlugin) => scopeIndex(pluginScope(plugin)) < scopeIndex(kind);
  const plugins = next.map((plugin) => {
    const ancestor = previous.find((entry) => entry.id === plugin.id && isAncestor(entry));
    return ancestor && pluginSource(ancestor) === pluginSource(plugin) ? ancestor : snapshotPlugin(plugin);
  });
  const changedParents = new Set(plugins.filter(isAncestor));
  const previousParents = previous.filter(isAncestor);
  if (previousParents.length !== changedParents.size || previousParents.some((plugin) => !changedParents.has(plugin))) {
    throw new Error(`Scope ${id} cannot change ancestor plugins`);
  }
  return plugins;
}

interface ReconfigurableScope {
  readonly closed: boolean;
  setChanging(changing: boolean): void;
  pauseWrites(): void;
  writesSettled(): Promise<void>;
  waitForClose(): Promise<void> | undefined;
  stop(): Promise<void>;
  start(): Promise<void>;
}

export async function replacePluginScopes(
  scopes: readonly ReconfigurableScope[],
  waitForActive: () => Promise<void>,
  assertOpen: () => void,
): Promise<void> {
  for (const scope of scopes) scope.setChanging(true);
  const reverse = [...scopes].reverse();
  try {
    await waitForActive();
    for (const scope of scopes) scope.pauseWrites();
    await Promise.all(scopes.map((scope) => scope.writesSettled()));
    assertOpen();
    for (const scope of reverse) {
      if (scope.closed) await scope.waitForClose();
    }
    const remaining = scopes.filter((scope) => !scope.closed);
    for (const scope of [...remaining].reverse()) await scope.stop();
    for (const scope of remaining) await scope.start();
  } catch (error) {
    const cleanupErrors: unknown[] = [];
    for (const scope of reverse) {
      try {
        await scope.stop();
      } catch (cleanup) {
        cleanupErrors.push(cleanup);
      }
    }
    if (cleanupErrors.length)
      throw new AggregateError([error, ...cleanupErrors], "Plugin replacement and cleanup failed", { cause: error });
    throw error;
  } finally {
    for (const scope of scopes) scope.setChanging(false);
  }
}

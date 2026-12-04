import type { AnyPlugin, ServiceToken } from "./types.js";

type PluginService = Pick<ServiceToken, "id" | "scope">;

function serviceKey(service: PluginService): string {
  return `${service.scope}:${service.id}`;
}

/** @experimental */
export function pluginsProvide(plugins: readonly AnyPlugin[], service: PluginService): boolean {
  const key = serviceKey(service);
  return plugins.some((plugin) => plugin.provides?.some((provided) => serviceKey(provided) === key));
}

/** @experimental */
export function composeDefaultPlugins(defaults: readonly AnyPlugin[], selected: readonly AnyPlugin[]): AnyPlugin[] {
  const ids = new Set(selected.map((plugin) => plugin.id));
  const services = new Set(selected.flatMap((plugin) => plugin.provides?.map(serviceKey) ?? []));
  return [
    ...defaults.filter(
      (plugin) => !ids.has(plugin.id) && !plugin.provides?.some((service) => services.has(serviceKey(service))),
    ),
    ...selected,
  ];
}

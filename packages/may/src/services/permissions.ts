import type { PermissionPolicy } from "../permissions/index.js";
import { definePlugin, type PluginContext, type PluginDefinition } from "../plugin/index.js";
import { services, factoryMetadata, type PluginFactoryMetadata } from "./index.js";

/** @experimental */
export interface PermissionPluginOptions<C = unknown> extends PluginFactoryMetadata<C> {
  readonly id?: string;
  readonly create: (context: PluginContext<C>) => PermissionPolicy | Promise<PermissionPolicy>;
  readonly dispose?: (policy: PermissionPolicy) => void | Promise<void>;
}
/** @experimental */
export function createPermissionPlugin<C = unknown>(options: PermissionPluginOptions<C>): PluginDefinition<C> {
  return definePlugin({
    ...factoryMetadata(options),
    id: options.id ?? "may.permissions",
    provides: [services.permissionPolicy],
    async setup(context) {
      const policy = await options.create(context);
      const { dispose } = options;
      if (dispose) context.defer(() => dispose.call(options, policy));
      if (typeof policy !== "function") throw new TypeError("Permission plugin must create a policy");
      context.provide(services.permissionPolicy, policy);
    },
  });
}

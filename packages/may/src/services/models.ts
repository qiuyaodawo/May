import { omitUndefined, type Model } from "../core/index.js";
import { definePlugin, type Disposer, type PluginContext, type PluginDefinition } from "../plugin/index.js";
import {
  services,
  factoryMetadata,
  type ModelInfo,
  type ModelWrapper,
  type ContributionOptions,
  type PluginFactoryMetadata,
} from "./index.js";

/** @experimental */
export interface ModelPluginOptions<C = unknown> extends PluginFactoryMetadata<C> {
  readonly id?: string;
  readonly create: (context: PluginContext<C>) => Model | Promise<Model>;
  readonly info?: ModelInfo;
  readonly dispose?: (model: Model) => void | Promise<void>;
}
/** @experimental */
export function createModelPlugin<C = unknown>(options: ModelPluginOptions<C>): PluginDefinition<C> {
  const info = options.info === undefined ? undefined : snapshotModelInfo(options.info);
  return definePlugin({
    ...factoryMetadata(options),
    id: options.id ?? "may.model",
    provides: [services.model, ...(info === undefined ? [] : [services.modelInfo])],
    async setup(context) {
      const model = await options.create(context);
      const { dispose } = options;
      if (dispose) context.defer(() => dispose.call(options, model));
      if (typeof model?.stream !== "function") throw new TypeError("Model plugin must create a Model");
      context.provide(services.model, model);
      if (info !== undefined) context.provide(services.modelInfo, info);
    },
  });
}

function snapshotModelInfo(info: ModelInfo): ModelInfo {
  for (const key of ["provider", "model", "adapter", "profile"] as const) {
    const value = info[key];
    if (
      (value === undefined && (key === "provider" || key === "model")) ||
      (value !== undefined && (typeof value !== "string" || value.trim() === ""))
    ) {
      throw new TypeError(`Model info ${key} must be a non-empty string`);
    }
  }
  return Object.freeze({ ...info });
}

/** @experimental */
export interface ModelWrapperPluginOptions<C = unknown>
  extends Omit<ContributionOptions, "pluginOrder">, PluginFactoryMetadata<C> {
  readonly create: (context: PluginContext<C>) => ModelWrapper | Promise<ModelWrapper>;
  readonly dispose?: Disposer;
}
/** @experimental */
export function createModelWrapperPlugin<C = unknown>(options: ModelWrapperPluginOptions<C>): PluginDefinition<C> {
  return definePlugin({
    ...factoryMetadata(options, [{ service: services.modelWrappers }]),
    id: options.id,
    async setup(context) {
      if (options.dispose) context.defer(options.dispose);
      context.defer(
        context.get(services.modelWrappers).add(
          await options.create(context),
          omitUndefined({
            id: context.pluginId,
            pluginOrder: context.pluginOrder,
            order: options.order,
          }),
        ),
      );
    },
  });
}

import { ToolRegistry, type Model, type Tool } from "../core/index.js";
import type { ContextFactory, InstructionSourceEntry } from "../context/index.js";
import type { Disposer } from "../plugin/index.js";

/** @experimental */
export interface ContributionOptions {
  readonly id: string;
  readonly order?: number;
  readonly pluginOrder?: number;
}

/** @experimental */
export interface ContributionRegistry<T> {
  add(value: T, options: ContributionOptions): Disposer;
}

/** @experimental */
export interface ToolSourceRegistry extends ContributionRegistry<ToolSource> {
  snapshot(): Iterable<Tool>;
}

/** @experimental */
export interface InstructionSourceRegistry extends ContributionRegistry<InstructionSource> {
  snapshot(): string;
  snapshotEntries?(): readonly InstructionSourceEntry[];
}

/** @experimental */
export interface ModelWrapperRegistry extends ContributionRegistry<ModelWrapper> {
  apply(model: Model): Model;
}

/** @experimental */
export interface ContextWrapperRegistry extends ContributionRegistry<ContextWrapper> {
  apply(factory: ContextFactory): ContextFactory;
}

interface Entry<T> {
  readonly value: T;
  readonly options: ContributionOptions;
  readonly sequence: number;
}

class Contributions<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private sequence = 0;

  add(value: T, options: ContributionOptions): Disposer {
    if (typeof value !== "function") throw new TypeError("Contribution must be a function");
    if (typeof options.id !== "string" || options.id.trim() === "") throw new TypeError("Contribution id is required");
    if (![options.order ?? 0, options.pluginOrder ?? 0].every(Number.isFinite))
      throw new TypeError("Contribution order must be finite");
    if (this.entries.has(options.id)) throw new Error(`Duplicate contribution id: ${options.id}`);
    const entry = { value, options: Object.freeze({ ...options }), sequence: this.sequence++ };
    this.entries.set(options.id, entry);
    return () => {
      if (this.entries.get(options.id) === entry) this.entries.delete(options.id);
    };
  }

  protected values(): readonly T[] {
    return this.orderedEntries().map((entry) => entry.value);
  }

  protected orderedEntries(): readonly Entry<T>[] {
    return [...this.entries.values()].sort(
      (left, right) =>
        (left.options.order ?? 0) - (right.options.order ?? 0) ||
        (left.options.pluginOrder ?? 0) - (right.options.pluginOrder ?? 0) ||
        left.sequence - right.sequence,
    );
  }
}

/** @experimental */
export type ToolSource = () => Iterable<Tool>;
/** @experimental */
export class ToolSources extends Contributions<ToolSource> implements ToolSourceRegistry {
  snapshot(): ToolRegistry {
    const catalog = new ToolRegistry();
    for (const source of this.values()) catalog.registerAll(source());
    return catalog.snapshot();
  }
}

/** @experimental */
export type InstructionSource = () => string;
/** @experimental */
export class InstructionSources extends Contributions<InstructionSource> implements InstructionSourceRegistry {
  snapshot(): string {
    return this.snapshotEntries()
      .map(({ text }) => text)
      .filter(Boolean)
      .join("\n\n");
  }

  snapshotEntries(): readonly InstructionSourceEntry[] {
    return this.orderedEntries().map(({ options, value }) => {
      const text = value();
      if (typeof text !== "string") throw new TypeError("Instruction source must return a string");
      return { id: options.id, text };
    });
  }
}

/** @experimental */
export type ModelWrapper = (model: Model) => Model;
/** @experimental */
export class ModelWrappers extends Contributions<ModelWrapper> implements ModelWrapperRegistry {
  apply(model: Model): Model {
    for (const wrapper of this.values()) {
      model = wrapper(model);
      if (typeof model?.stream !== "function") throw new TypeError("Model wrapper must return a Model");
    }
    return model;
  }
}

/** @experimental */
export type ContextWrapper = (factory: ContextFactory) => ContextFactory;
/** @experimental */
export class ContextWrappers extends Contributions<ContextWrapper> implements ContextWrapperRegistry {
  apply(factory: ContextFactory): ContextFactory {
    for (const wrapper of this.values()) {
      factory = wrapper(factory);
      if (typeof factory?.create !== "function") throw new TypeError("Context wrapper must return a ContextFactory");
    }
    return factory;
  }
}

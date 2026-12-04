import type { HookContext, HookDefinition, HookDispatcher } from "../core/index.js";
import { asError, handlerContext, immutable, withDeadline, type HookRegistration } from "./hooks.js";
import type { Disposer, PluginHostOptions } from "./types.js";

export interface ResolvedPluginHostOptions extends PluginHostOptions {
  readonly timeoutMs: number;
  readonly hooks: NonNullable<PluginHostOptions["hooks"]>;
  readonly services: NonNullable<PluginHostOptions["services"]>;
}

export class PluginHookDispatcher implements HookDispatcher {
  private readonly hooks: ReadonlyMap<string, HookDefinition<unknown>>;

  constructor(
    private readonly options: ResolvedPluginHostOptions,
    private readonly handlers: (name: string) => readonly HookRegistration[],
    private readonly track: (pending: Promise<unknown>, cancel: Disposer) => void,
    private readonly dispatch: <T>(operation: (signal: AbortSignal) => Promise<T>) => Promise<T>,
  ) {
    this.hooks = new Map(options.hooks.map((hook) => [hook.name, hook]));
  }

  resolveHook<T>(hook: HookDefinition<T>, kind: "transform" | "observe"): HookDefinition<unknown> {
    const canonical = this.hooks.get(hook.name);
    if (!canonical || canonical.kind !== kind || hook.kind !== kind)
      throw new Error(`Hook ${hook.name} is unavailable as ${kind}`);
    return canonical;
  }

  transform<T>(hook: HookDefinition<T>, value: T, context: HookContext): Promise<T> {
    return this.dispatch((signal) => this.transformValue(hook, value, context, signal));
  }

  private async transformValue<T>(
    hook: HookDefinition<T>,
    value: T,
    context: HookContext,
    cancellation: AbortSignal,
  ): Promise<T> {
    const canonical = this.resolveHook(hook, "transform");
    if (!canonical.allowAborted) context.signal.throwIfAborted();
    let current = value;
    for (const registration of this.handlers(hook.name)) {
      const parentSignal = AbortSignal.any([
        registration.signal,
        cancellation,
        ...(canonical.allowAborted ? [] : [context.signal]),
      ]);
      const result = await withDeadline(
        (signal) => registration.handler(immutable(current), handlerContext(context, signal)),
        parentSignal,
        registration.options.timeoutMs ?? this.options.timeoutMs,
        `Hook ${hook.name} in plugin ${registration.pluginId}`,
        (task, cancel) => this.track(task, cancel),
      );
      if (result !== undefined) current = canonical.validate(structuredClone(result)) as T;
    }
    return current;
  }

  observe<T>(hook: HookDefinition<T>, value: T, context: HookContext): Promise<void> {
    return this.dispatch((signal) => this.observeValue(hook, value, context, signal));
  }

  private async observeValue<T>(
    hook: HookDefinition<T>,
    value: T,
    context: HookContext,
    cancellation: AbortSignal,
  ): Promise<void> {
    const canonical = this.resolveHook(hook, "observe");
    if (!canonical.allowAborted) context.signal.throwIfAborted();
    const registrations = this.handlers(hook.name);
    if (registrations.length === 0) return;
    const current = immutable(value);
    for (const registration of registrations) {
      const parentSignal = AbortSignal.any([
        registration.signal,
        cancellation,
        ...(canonical.allowAborted ? [] : [context.signal]),
      ]);
      try {
        const result = await withDeadline(
          (signal) => registration.handler(current, handlerContext(context, signal)),
          parentSignal,
          registration.options.timeoutMs ?? this.options.timeoutMs,
          `Hook ${hook.name} in plugin ${registration.pluginId}`,
          (task, cancel) => this.track(task, cancel),
        );
        if (result !== undefined) throw new Error(`Observation hook ${hook.name} cannot return a replacement`);
      } catch (error) {
        if (
          (registration.options.failure ?? canonical.failure ?? "propagate") !== "isolate" ||
          registration.signal.aborted ||
          cancellation.aborted ||
          (!canonical.allowAborted && context.signal.aborted)
        )
          throw error;
        const report = this.options.onHookError;
        if (!report) throw new Error(`Hook ${hook.name} isolation requires onHookError`, { cause: error });
        await withDeadline(
          (signal) =>
            report.call(
              this.options,
              asError(error),
              canonical,
              registration.pluginId,
              handlerContext(context, signal),
            ),
          parentSignal,
          registration.options.timeoutMs ?? this.options.timeoutMs,
          `Hook ${hook.name} error reporter`,
          (task, cancel) => this.track(task, cancel),
        );
      }
    }
  }
}

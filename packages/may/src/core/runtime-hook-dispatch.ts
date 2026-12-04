import { FatalToolExecutionError, HookExecutionError } from "./errors.js";
import type { HookContext, HookDefinition, HookDispatcher } from "./hooks.js";

export interface RuntimeHookDispatch {
  transform<T>(hook: HookDefinition<T>, value: T, context: HookContext): Promise<T>;
  observe<T>(hook: HookDefinition<T>, value: T, context: HookContext): Promise<void>;
}

export function bindRuntimeHooks(hooks: HookDispatcher | undefined): RuntimeHookDispatch {
  return {
    async transform(hook, value, context) {
      if (hooks === undefined) return value;
      try {
        return await hooks.transform(hook, value, context);
      } catch (error) {
        const failure = error instanceof HookExecutionError ? error : new HookExecutionError(error, hook.name);
        if (hook.name.startsWith("tool.")) throw new FatalToolExecutionError(failure.message, { cause: failure });
        throw failure;
      }
    },
    async observe(hook, value, context) {
      if (hooks === undefined) return;
      try {
        await hooks.observe(hook, value, context);
      } catch (error) {
        throw error instanceof HookExecutionError ? error : new HookExecutionError(error, hook.name);
      }
    },
  };
}

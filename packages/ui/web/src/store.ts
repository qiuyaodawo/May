/** @experimental */
export interface SubscribeOptions {
  readonly signal?: AbortSignal;
  readonly immediate?: boolean;
}

/** @experimental */
export interface Signal<T> {
  get(): T;
  set(next: T): void;
  update(updater: (current: T) => T): void;
  subscribe(listener: (value: T) => void, options?: SubscribeOptions): () => void;
}

/** @experimental */
export interface Store<T extends object> {
  get(): T;
  set(next: T): void;
  update(updater: (current: T) => T): void;
  subscribe(listener: (state: T) => void, options?: SubscribeOptions): () => void;
  select<S>(
    selector: (state: T) => S,
    listener: (selected: S) => void,
    options?: SubscribeOptions & { readonly equals?: (a: S, b: S) => boolean },
  ): () => void;
}

/** @experimental */
export function shallowEqualArray<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

/** @experimental */
export function shallowEqualRecord<T extends Record<string, unknown>>(a: T | undefined, b: T | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || !Object.is(a[key], b[key])) return false;
  }
  return true;
}

function attachAbortCleanup(signal: AbortSignal | undefined, unsubscribe: () => void): () => void {
  if (!signal) return unsubscribe;
  if (signal.aborted) {
    unsubscribe();
    return () => {
      // Already unsubscribed on aborted signal.
    };
  }
  const onAbort = () => unsubscribe();
  signal.addEventListener("abort", onAbort, { once: true });
  return () => {
    signal.removeEventListener("abort", onAbort);
    unsubscribe();
  };
}

/**
 * Minimal zero-dependency reactive signal with AbortSignal subscription cleanup.
 * @experimental
 */
export function createSignal<T>(initial: T, equals: (a: T, b: T) => boolean = Object.is): Signal<T> {
  let value = initial;
  const listeners = new Set<(next: T) => void>();

  return {
    get: () => value,
    set(next: T) {
      if (equals(value, next)) return;
      value = next;
      for (const listener of [...listeners]) listener(value);
    },
    update(updater: (current: T) => T) {
      const next = updater(value);
      if (equals(value, next)) return;
      value = next;
      for (const listener of [...listeners]) listener(value);
    },
    subscribe(listener: (next: T) => void, options?: SubscribeOptions): () => void {
      if (options?.signal?.aborted) {
        return () => {
          // Subscription skipped because signal is already aborted.
        };
      }
      listeners.add(listener);
      if (options?.immediate) listener(value);
      return attachAbortCleanup(options?.signal, () => {
        listeners.delete(listener);
      });
    },
  };
}

/**
 * Minimal zero-dependency reactive store with selector-level deduplication and AbortSignal cleanup.
 * Replaces ad-hoc closure bags and JSON.stringify dirty-check signatures.
 * @experimental
 */
export function createStore<T extends object>(initial: T): Store<T> {
  const signal = createSignal<T>(initial);
  return {
    get: () => signal.get(),
    set: (next: T) => signal.set(next),
    update: (updater: (current: T) => T) => signal.update(updater),
    subscribe: (listener, options) => signal.subscribe(listener, options),
    select<S>(
      selector: (state: T) => S,
      listener: (selected: S) => void,
      options?: SubscribeOptions & { readonly equals?: (a: S, b: S) => boolean },
    ): () => void {
      if (options?.signal?.aborted) {
        return () => {
          // Selector subscription skipped because signal is already aborted.
        };
      }
      const equals = options?.equals ?? Object.is;
      let current = selector(signal.get());
      if (options?.immediate) listener(current);
      return signal.subscribe(
        (state) => {
          const next = selector(state);
          if (equals(current, next)) return;
          current = next;
          listener(current);
        },
        options?.signal ? { signal: options.signal } : undefined,
      );
    },
  };
}

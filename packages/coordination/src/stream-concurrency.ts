import { omitUndefined, type Model } from "@sortedyuan/may/core";

/** Share the same limiter across every model wrapper for a provider. @experimental */
export interface StreamConcurrencyLimiter {
  acquire(signal: AbortSignal): Promise<() => void>;
}

/** @experimental */
export function createStreamConcurrencyLimiter(limit: number): StreamConcurrencyLimiter {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Stream concurrency must be a positive integer");
  let active = 0;
  const pending = new Set<() => void>();
  function release() {
    if (active === 0) throw new Error("No active stream slot");
    active--;
    pending.values().next().value?.();
  }

  return {
    async acquire(signal) {
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        function start() {
          pending.delete(start);
          signal.removeEventListener("abort", abort);
          active++;
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            release();
          });
        }
        function abort() {
          pending.delete(start);
          reject(signal.reason);
        }
        if (active < limit) start();
        else {
          pending.add(start);
          signal.addEventListener("abort", abort, { once: true });
        }
      });
    },
  };
}

/** @experimental */
export function createStreamConcurrencyModel(model: Model, limit: number | StreamConcurrencyLimiter): Model {
  const limiter = typeof limit === "number" ? createStreamConcurrencyLimiter(limit) : limit;
  return {
    get configuration() {
      return model.configuration;
    },
    get limits() {
      return model.limits;
    },
    get capabilityVersion() {
      return model.capabilityVersion;
    },
    get supportsRequestRecording() {
      return model.supportsRequestRecording === true;
    },
    get reportsAttempts() {
      return model.reportsAttempts;
    },
    get contextCompactor() {
      return model.contextCompactor;
    },
    ...omitUndefined({ preflight: model.preflight?.bind(model) }),
    async *stream(request, options) {
      const release = await limiter.acquire(options.signal);
      try {
        options.signal.throwIfAborted();
        yield* model.stream(request, options);
      } finally {
        release();
      }
    },
  };
}

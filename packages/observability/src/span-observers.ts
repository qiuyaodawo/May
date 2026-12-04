import type { TelemetryLimits } from "./limits.js";
import { SpanMetrics } from "./metrics.js";
import { registerObserverLimits } from "./observer-limits.js";
import type { MetricRecorder, ObservabilityErrorHandler, SpanObserver, TraceSpanEventData } from "./types.js";

export function createSpanObservers(
  observer: SpanObserver | undefined,
  metrics: MetricRecorder | undefined,
  limits: Required<TelemetryLimits>,
): readonly SpanObserver[] {
  if (observer !== undefined) registerObserverLimits(observer, limits);
  return [observer, metrics === undefined ? undefined : new SpanMetrics(metrics)].filter(
    (value): value is SpanObserver => value !== undefined,
  );
}

export function notifySpanObservers(
  observers: readonly SpanObserver[],
  callback: (observer: SpanObserver) => void,
  onError: ObservabilityErrorHandler | undefined,
): void {
  for (const observer of observers) {
    try {
      callback(observer);
    } catch (error) {
      reportObservabilityError(onError, error);
    }
  }
}

export function reportObservabilityError(handler: ObservabilityErrorHandler | undefined, error: unknown): void {
  try {
    handler?.(error);
  } catch {
    return;
  }
}

export function appendSpanEvent(events: TraceSpanEventData[], event: TraceSpanEventData, limit: number): void {
  events.push(Object.freeze(event));
  if (events.length > limit) events.shift();
}

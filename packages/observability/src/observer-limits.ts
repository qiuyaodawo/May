import { DEFAULT_TELEMETRY_LIMITS, type TelemetryLimits } from "./limits.js";

const observerLimits = new WeakMap<object, Required<TelemetryLimits>>();

export function registerObserverLimits(target: object, limits: Required<TelemetryLimits>): void {
  const existing = observerLimits.get(target);
  observerLimits.set(
    target,
    existing === undefined
      ? limits
      : {
          maxAttributes: Math.max(existing.maxAttributes, limits.maxAttributes),
          maxStringLength: Math.max(existing.maxStringLength, limits.maxStringLength),
          maxArrayLength: Math.max(existing.maxArrayLength, limits.maxArrayLength),
          maxEvents: Math.max(existing.maxEvents, limits.maxEvents),
        },
  );
}

export function getObserverLimits(target: object): Required<TelemetryLimits> {
  return observerLimits.get(target) ?? DEFAULT_TELEMETRY_LIMITS;
}

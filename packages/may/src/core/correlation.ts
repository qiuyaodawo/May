import { omitUndefined } from "./omit-undefined.js";
import type { TraceAttributes, TraceContext } from "./tracing.js";

/** @experimental */
export interface TelemetryCorrelation {
  readonly version: 1;
  readonly taskId?: string;
  readonly coordinationId?: string;
  readonly dispatchId?: string;
  readonly schedulerExecutionId?: string;
  readonly resumedFromRunId?: string;
  readonly parent?: TraceContext;
}

/** 跨进程只传递经过验证的身份；禁止附带消息、参数和凭据。
 * @experimental
 */
export function validateTelemetryCorrelation(value: unknown): TelemetryCorrelation {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Invalid telemetry correlation");
  const input = value as Record<string, unknown>;
  const keys = ["taskId", "coordinationId", "dispatchId", "schedulerExecutionId", "resumedFromRunId"] as const;
  if (
    input.version !== 1 ||
    Object.keys(input).some(
      (key) => key !== "version" && key !== "parent" && !keys.includes(key as (typeof keys)[number]),
    )
  ) {
    throw new TypeError("Unsupported telemetry correlation format");
  }
  const identities: Partial<Record<(typeof keys)[number], string>> = {};
  for (const key of keys) {
    const identity = input[key];
    if (identity === undefined) continue;
    if (
      typeof identity !== "string" ||
      !identity.length ||
      identity.length > 256 ||
      /[\u0000-\u001f\u007f]/u.test(identity)
    ) {
      throw new TypeError(`Invalid telemetry correlation ${key}`);
    }
    identities[key] = identity;
  }
  let trace: TraceContext | undefined;
  if (input.parent !== undefined) {
    if (!input.parent || typeof input.parent !== "object" || Array.isArray(input.parent))
      throw new TypeError("Invalid telemetry parent");
    const parent = input.parent as Record<string, unknown>;
    if (
      Object.keys(parent).some((key) => !["traceId", "spanId", "sampled"].includes(key)) ||
      typeof parent.traceId !== "string" ||
      !/^[a-f0-9]{32}$/u.test(parent.traceId) ||
      /^0+$/u.test(parent.traceId) ||
      typeof parent.spanId !== "string" ||
      !/^[a-f0-9]{16}$/u.test(parent.spanId) ||
      /^0+$/u.test(parent.spanId) ||
      (parent.sampled !== undefined && typeof parent.sampled !== "boolean")
    )
      throw new TypeError("Invalid telemetry parent identity");
    trace = Object.freeze(omitUndefined({ traceId: parent.traceId, spanId: parent.spanId, sampled: parent.sampled }));
  }
  return Object.freeze(omitUndefined({ version: 1 as const, ...identities, parent: trace }));
}

/** @experimental */
export function correlationTraceAttributes(value: TelemetryCorrelation): TraceAttributes {
  const correlation = validateTelemetryCorrelation(value);
  return omitUndefined({
    "may.correlation.version": 1,
    "may.task.id": correlation.taskId,
    "may.coordination.id": correlation.coordinationId,
    "may.dispatch.id": correlation.dispatchId,
    "may.scheduler.execution_id": correlation.schedulerExecutionId,
    "may.run.resumed_from": correlation.resumedFromRunId,
  });
}

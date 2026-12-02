import type { SessionEventType } from "./history.js";

/**
 * Strict allowlist of session event types safe to expose through model-facing
 * history tools. Host-only lifecycle, permission/approval, presentation,
 * opaque runtime/plugin state, and provider request recording events are excluded.
 */
export const MODEL_VISIBLE_SESSION_EVENT_TYPES: readonly SessionEventType[] = [
  "input.generated",
  "input.submitted",
  "input.steering.queued",
  "input.steering.delivered",
  "input.steering.finished",
  "run.started",
  "run.settled",
  "run.budget.exceeded",
  "tool.started",
  "run.interrupted",
  "recovery.resolved",
  "context.compacted",
  "assistant.completed",
  "tool.completed",
  "tool.failed",
  "run.completed",
  "run.yielded",
  "run.failed",
  "run.cancelled",
] as const;

const MODEL_VISIBLE_EVENT_TYPE_SET: ReadonlySet<string> = new Set(MODEL_VISIBLE_SESSION_EVENT_TYPES);

export function isModelVisibleSessionEventType(type: string): type is SessionEventType {
  return MODEL_VISIBLE_EVENT_TYPE_SET.has(type);
}

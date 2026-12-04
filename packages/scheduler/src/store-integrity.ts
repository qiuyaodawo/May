import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { omitUndefined } from "@sortedyuan/may/core";
import type { ExecutionRecord, ScheduledJob, SchedulerEvent, SchedulerStore } from "./types.js";
import {
  cloneJson,
  validateEvent,
  validateId,
  validateJobInput,
  validateRevision,
  validateTimestamp,
} from "./validation.js";

export interface StoredEvent {
  event: SchedulerEvent;
  executionIds: string[];
}

export function initializeStore(store: SchedulerStore): void {
  store.transaction(() => {
    const schema = store.get<{ version: number }>("meta", "schema");
    if (schema !== undefined && schema.version !== 1) {
      throw new Error("Unsupported scheduler storage schema");
    }
    if (schema === undefined) {
      if (["jobs", "executions", "events"].some((collection) => store.list(collection).length > 0)) {
        throw new Error("Scheduler storage has records without schema metadata");
      }
      store.put("meta", "schema", { version: 1 });
      store.put("meta", "sequence", { value: 0 });
    }
    const sequence = store.get<{ value: number }>("meta", "sequence");
    if (sequence === undefined || !Number.isSafeInteger(sequence.value) || sequence.value < 0) {
      throw new Error("Invalid scheduler execution sequence");
    }
    for (const job of store.list<ScheduledJob>("jobs")) {
      validateStoredJob(store, job);
    }
    const seenSequences = new Set<number>();
    for (const record of store.list<ExecutionRecord>("executions")) {
      if (
        !Number.isSafeInteger(record.seq) ||
        record.seq < 1 ||
        record.seq > sequence.value ||
        seenSequences.has(record.seq)
      ) {
        throw new Error("Invalid stored execution sequence");
      }
      validateId(record.id);
      validateTimestamp(record.createdAt);
      validateTimestamp(record.updatedAt);
      validateStoredJob(store, record.job);
      if (!["pending", "dispatching", "submitted", "failed", "skipped"].includes(record.status)) {
        throw new Error("Invalid stored execution status");
      }
      if (record.status === "submitted") validateId(record.taskId);
      else if (record.taskId !== undefined) throw new Error("Unsubmitted execution has a task identifier");
      if (record.detail !== undefined && typeof record.detail !== "string") throw new Error("Invalid execution detail");
      if (record.event !== undefined) {
        validateEvent(record.event);
        if (
          record.scheduledAt !== undefined ||
          record.job.trigger.type !== "event" ||
          record.job.trigger.topic !== record.event.topic
        )
          throw new Error("Invalid execution event");
        const identity = executionIdentity(["event", record.event.source, record.event.id]);
        const event = store.get<StoredEvent>("events", identity);
        if (
          event === undefined ||
          !event.executionIds.includes(record.id) ||
          !isDeepStrictEqual(event.event, record.event)
        ) {
          throw new Error("Execution event metadata is inconsistent");
        }
      } else {
        validateTimestamp(record.scheduledAt);
        if (record.job.trigger.type === "event") throw new Error("Event execution is missing event content");
      }
      seenSequences.add(record.seq);
    }
    for (const event of store.list<StoredEvent>("events")) {
      validateEvent(event.event);
      if (!Array.isArray(event.executionIds) || new Set(event.executionIds).size !== event.executionIds.length) {
        throw new Error("Invalid event execution references");
      }
      for (const id of event.executionIds) {
        validateId(id);
        const record = store.get<ExecutionRecord>("executions", id);
        if (record === undefined || !isDeepStrictEqual(record.event, event.event))
          throw new Error("Event execution reference is inconsistent");
      }
    }
  });
}

function validateStoredJob(store: SchedulerStore, job: ScheduledJob): void {
  validateJobInput({ id: job.id, enabled: job.enabled, trigger: job.trigger, task: job.task, misfire: job.misfire });
  validateRevision(job.revision);
  validateTimestamp(job.createdAt);
  validateTimestamp(job.updatedAt);
  if (job.nextAt !== undefined) {
    validateTimestamp(job.nextAt);
    if (!job.enabled || job.trigger.type === "event") throw new Error("Invalid stored job nextAt");
  } else if (job.enabled && job.trigger.type === "cron") {
    throw new Error("Enabled cron job is missing nextAt");
  }
  if (store.get("meta", executionIdentity(["job", job.id])) === undefined)
    throw new Error("Stored job lacks identity metadata");
}

export function executionIdentity(parts: readonly (string | number)[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function createExecution(
  store: SchedulerStore,
  job: ScheduledJob,
  id: string,
  timestamp: string,
  status: "pending" | "skipped",
  scheduledAt?: string,
  event?: SchedulerEvent,
  detail?: string,
): boolean {
  if (store.get("executions", id) !== undefined) return false;
  const sequence = store.get<{ value: number }>("meta", "sequence");
  if (sequence === undefined || !Number.isSafeInteger(sequence.value + 1)) {
    throw new RangeError("Scheduler execution sequence exhausted");
  }
  const record: ExecutionRecord = {
    id,
    seq: sequence.value + 1,
    job: cloneJson(job),
    status,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...omitUndefined({ scheduledAt, event: event === undefined ? undefined : cloneJson(event), detail }),
  };
  store.put("meta", "sequence", { value: record.seq });
  store.put("executions", id, record);
  return true;
}

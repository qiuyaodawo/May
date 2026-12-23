import type { AsyncStateSerializer } from "@sortedyuan/may/core";
import type {
  CoordinationAgent,
  CoordinationPolicy,
  CoordinationSnapshot,
  CoordinationTask,
  TaskExecution,
} from "./types.js";

export interface RuntimeCommandHost {
  readonly serial: AsyncStateSerializer;
  readonly state: CoordinationSnapshot;
  readonly agents: ReadonlyMap<string, CoordinationAgent>;
  readonly policy: CoordinationPolicy;
  readonly closing: boolean;
  readonly active: ReadonlyMap<string, { readonly controller: AbortController }>;
  assertOpen(): void;
  save(state: CoordinationSnapshot): Promise<void>;
  execution(task: CoordinationTask): TaskExecution;
  pump(): Promise<void>;
  fail(error: unknown): void;
}

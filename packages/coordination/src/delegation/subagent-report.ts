import {
  RunCancelledError,
  hasPendingServerToolInteraction,
  omitUndefined,
  type ModelRequest,
  type RunBudget,
  type RunBudgetProgress,
} from "@sortedyuan/may/core";
import {
  sharedBudgetTotals,
  type CoordinationSnapshot,
  type CoordinationTask,
  type SharedBudgetSnapshot,
  type SharedBudgetTotals,
} from "../index.js";
import type { DelegationState, DelegationTask } from "./delegation.js";
import { admissions } from "./subagent-admission.js";
import { stagesEnabled } from "./subagent-delivery.js";
import { DelegationRecoveryError } from "./errors.js";
import { MAIN_TASK_ID, bounded } from "./subagent-constants.js";
import type { SubagentConfiguration } from "./subagents.js";

/** Read the same journal as delegation_status before the next model attempt is admitted. */
export async function withSharedProgress(
  request: ModelRequest,
  config: SubagentConfiguration | undefined,
  ledger: { totals(): Promise<SharedBudgetTotals> } | undefined,
  startedAt: number | undefined,
  child?: RunBudgetProgress,
  taskId = MAIN_TASK_ID,
): Promise<ModelRequest> {
  if (!config || !ledger || startedAt === undefined || hasPendingServerToolInteraction(request.messages))
    return request;
  const enforce = stagesEnabled(config);
  const admission = admissions.get(ledger);
  if (
    !admission ||
    !(
      enforce ||
      config.reserveMainCalls ||
      config.reserveMainTokens ||
      config.reserveMainDurationMs ||
      config.maxCostUsd
    )
  )
    return request;
  const capacity = await admission.serial.run(async () => admission.capacity(await ledger.totals(), taskId));
  const final = capacity.finalAttempt || !capacity.canDelegateAfterAttempt;
  const tools =
    !enforce || !final
      ? request.tools
      : request.tools.filter((tool) =>
          capacity.finalAttempt
            ? taskId !== MAIN_TASK_ID && tool.name === "submit_result"
            : tool.name !== "delegate_tasks" && tool.name !== "continue_delegated_task",
        );
  const last = request.messages.at(-1);
  if (last?.role !== "tool" && !(enforce && last?.role === "user"))
    return tools === request.tools ? request : { ...request, tools };
  const describe = (view: typeof capacity.shared) =>
    [
      `remainingMs=${view.remainingMs} calls=${view.remainingCalls ?? "uncapped"}`,
      ...(view.remainingTokens === undefined ? [] : [`tokens=${view.remainingTokens}`]),
      ...(view.remainingCostUsd === undefined ? [] : [`USD=${view.remainingCostUsd}`]),
    ].join(" ");
  const text = [
    "\n[Shared request before this attempt, concurrent use may change it]",
    describe(capacity.shared),
    "Usable by this task after holds: " + describe(capacity),
    "For delegation after parent wake-up: " + describe(capacity.delegation),
    ...(child
      ? [
          `Child Run after admission: steps=${child.remaining.steps ?? "uncapped"} durationMs=${child.remaining.durationMs ?? "unlimited"}`,
        ]
      : []),
    ...(final || child?.finalizing
      ? [
          taskId !== MAIN_TASK_ID
            ? "Return verified findings and any partial work to the parent now."
            : "Use remaining resources for final delivery.",
        ]
      : []),
  ].join(" ");
  return {
    ...request,
    tools,
    messages: [...request.messages.slice(0, -1), { ...last, content: [...last.content, { type: "text", text }] }],
  };
}

/** Accounting is grouped by host-bound task identity, across turns, provider retries and compaction. */
export class RequestReport {
  readonly progress = new Map<string, string>();
  private readonly usage = new Map<string, NonNullable<DelegationTask["accounting"]>>();

  constructor(
    private readonly configuration: SubagentConfiguration,
    private readonly startedAt: number,
  ) {}

  get remainingMs(): number {
    return Math.max(0, this.configuration.limits.maxDurationMs - (Date.now() - this.startedAt));
  }

  childTimeBudget(): RunBudget | undefined {
    const reserve = this.configuration.reserveMainDurationMs;
    if (!reserve) return;
    const maxDurationMs = this.remainingMs - reserve;
    if (maxDurationMs <= 0) throw new Error("Request time reserved for final delivery");
    return { maxDurationMs };
  }

  update(snapshot: SharedBudgetSnapshot): void {
    const groups = new Map<string, SharedBudgetSnapshot["calls"][number][]>();
    for (const call of snapshot.calls) {
      const id = call.reservation.taskId ?? MAIN_TASK_ID;
      const group = groups.get(id) ?? [];
      group.push(call);
      groups.set(id, group);
    }
    for (const [taskId, calls] of groups) {
      const totals = sharedBudgetTotals({ ...snapshot, calls });
      this.usage.set(
        taskId,
        omitUndefined({
          modelCalls: totals.modelCalls,
          totalTokens: totals.totalTokens,
          usageComplete: totals.usageComplete,
          costUsd: totals.costComplete ? totals.costUsd : undefined,
        }),
      );
    }
  }

  project(task: DelegationTask): DelegationTask {
    return { ...task, ...omitUndefined({ accounting: this.usage.get(task.id), progress: this.progress.get(task.id) }) };
  }

  /** Child outputs and feedback are data. Never infer tool success from the child's report. */
  annotate(id: string, detail: string, files: string): string {
    const progress = this.progress.get(id);
    return bounded(
      [detail, ...(progress ? ["Unverified child progress: " + progress] : []), files].filter(Boolean).join("\n"),
      4096,
    );
  }
}

export function statusOf(
  tasks: readonly Pick<CoordinationTask, "id" | "status" | "limitedBy" | "parentTaskId">[],
  cancelling: string | undefined,
  budgetReason: string | undefined,
  scheduling = false,
): DelegationState["status"] {
  if (tasks.some((task) => task.status === "recovery-required")) return "recovery-required";
  if (tasks.some((task) => ["queued", "running", "waiting", "cancelling"].includes(task.status))) return "running";
  if (budgetReason !== undefined) return "failed";
  if (cancelling !== undefined) return "cancelled";
  const delivered = tasks.some((task) => task.id === MAIN_TASK_ID && task.status === "completed");
  if (tasks.some((task) => task.status === "failed" && !(delivered && task.limitedBy))) return "failed";
  if (
    tasks.some(
      (task) => task.status === "cancelled" && !(scheduling && delivered && task.parentTaskId === MAIN_TASK_ID),
    )
  )
    return "cancelled";
  return "completed";
}

export function failure(
  main: CoordinationTask | undefined,
  runtimeFailure: Error | undefined,
  cancelling: string | undefined,
  snapshot: CoordinationSnapshot,
): Error {
  if (main?.status === "cancelled" && cancelling !== undefined) return new RunCancelledError(cancelling);
  const blocked = snapshot.tasks.filter((task) => task.status === "recovery-required");
  if (blocked.length)
    return new DelegationRecoveryError(
      snapshot.id,
      blocked.map((task) => task.id),
    );
  if (runtimeFailure !== undefined) return runtimeFailure;
  if (main === undefined) return new Error("The request has no main task record");
  if (main.status === "cancelled") return new RunCancelledError(main.detail ?? "Request cancelled");
  return new Error(
    `The main request task is ${main.status}: ${main.detail ?? snapshot.stopReason ?? "no durable result"}`,
  );
}

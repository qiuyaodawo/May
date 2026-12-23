import type { MaybeCodeController } from "./controller.js";
import type { DelegationRequest, DelegationState, DelegationTask } from "@sortedyuan/coordination/delegation/types";
import { formatUsdCost, sanitizeTerminalText } from "@sortedyuan/tui";

export const DELEGATION_COMMAND_USAGE =
  "/delegations [show|notifications <on|off|status>|tools <task-id>|resolve <task-id> <failed|cancelled> <finding>]";

/** 按时间倒序列出本工作区的子 Agent 请求。 */
export function formatDelegationRequests(requests: readonly DelegationRequest[], active?: DelegationState): string {
  if (requests.length === 0 && active === undefined) {
    return "No sub-agent request has run in this session yet.";
  }
  const sections: string[] = [];
  if (active !== undefined) sections.push(renderRequest(active, "current request"));
  for (const request of requests) {
    if (active !== undefined && request.requestId === active.requestId) continue;
    sections.push(renderRequest(request, "earlier request"));
  }
  return sections.join("\n\n");
}

/** 一个子 Agent Session 的工具记录，按执行顺序。 */
export async function formatDelegationToolRecords(controller: MaybeCodeController, taskId: string): Promise<string> {
  const records = await controller.delegation.toolRecords(taskId);
  if (records.records.length === 0) {
    return `Task ${taskId} (${records.sessionId}) has no finished tool records.`;
  }
  return [
    `Task ${taskId} · Session ${records.sessionId}`,
    ...records.records.map(
      (record) =>
        `  step ${record.step} ${record.status} ${record.name}: ${record.summary.replace(/\s+/gu, " ").slice(0, 160)}`,
    ),
    records.truncated ? "  … more records were omitted" : "",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

/**
 * 为一个中断的子任务记录已经核对的结论。
 *
 * 由操作者说明核对结果；任何子 Agent 工具都不会被重放。
 */
export async function executeDelegationCommand(
  arguments_: readonly string[],
  controller: MaybeCodeController,
): Promise<string> {
  const { delegation } = controller;
  if (arguments_[0] === "notifications") {
    const mode = arguments_[1];
    if (arguments_.length !== 2 || !["on", "off", "status"].includes(mode ?? "")) {
      throw new Error(DELEGATION_COMMAND_USAGE);
    }
    if (mode !== "status") {
      if (delegation.setNotifications === undefined) throw new Error("Delegation notifications are unavailable");
      delegation.setNotifications(mode === "on");
    }
    return `Delegation notifications: ${delegation.notifications === true ? "on" : "off"}`;
  }
  if (!delegation.enabled) {
    return "Sub-agents are disabled in this workspace.";
  }
  const requests = delegation.listRequests();
  const verb = arguments_[0];
  if (arguments_.length === 0 || verb === "show") {
    return formatDelegationRequests(requests, delegation.getState());
  }
  if (verb === "tools") {
    const taskId = arguments_[1];
    if (arguments_.length !== 2 || taskId === undefined) throw new Error(DELEGATION_COMMAND_USAGE);
    return await formatDelegationToolRecords(controller, taskId);
  }
  if (verb === "resolve") {
    const status = arguments_[2];
    const taskId = arguments_[1];
    if (taskId === undefined || arguments_.length < 4 || (status !== "failed" && status !== "cancelled")) {
      throw new Error(DELEGATION_COMMAND_USAGE);
    }
    const finding = arguments_.slice(3).join(" ").trim();
    if (finding === "") throw new Error("A verified recovery finding is required");
    if (delegation.resolveDelegationRecovery === undefined) {
      throw new Error("Sub-agents are disabled in this workspace");
    }
    const request = requests.find((entry) => entry.tasks.some((task) => task.id === taskId));
    if (request === undefined) throw new Error(`Unknown sub-agent task: ${taskId}`);
    await delegation.resolveDelegationRecovery(request.requestId, taskId, finding, { status, detail: finding });
    return `Recorded a verified ${status} outcome for ${taskId}. No sub-agent tool was replayed.`;
  }
  throw new Error(DELEGATION_COMMAND_USAGE);
}

/** 按深度和 id 排序的任务列表。 */
export function delegationOrder(tasks: readonly DelegationTask[]): readonly DelegationTask[] {
  return [...tasks].sort((left, right) => left.depth - right.depth || left.id.localeCompare(right.id));
}

/** 一行任务状态，包含父子关系、文件与 Run。 */
export function renderDelegationTask(task: DelegationTask): string {
  const indent = "  ".repeat(Math.max(0, task.depth - 1));
  const outcome = task.limitedBy ? "limited (" + task.limitedBy + ")" : task.partial ? "partial" : task.status;
  const parts = [`${indent}${task.id} [${task.role}] ${outcome}`];
  if (task.parentTaskId !== undefined) parts.push(`parent ${task.parentTaskId}`);
  if (task.files !== undefined && task.files.length > 0) parts.push(`files ${task.files.join(", ")}`);
  if (task.changedFiles !== undefined && task.changedFiles.length > 0) {
    parts.push(`changed ${task.changedFiles.join(", ")}`);
  }
  if (task.runId !== undefined) parts.push(`run ${task.runId}`);
  const { accounting, progress } = task;
  if (accounting !== undefined) {
    const { modelCalls, totalTokens, usageComplete, costUsd } = accounting;
    parts.push(`${modelCalls} model ${modelCalls === 1 ? "call" : "calls"}, ${totalTokens} tokens`);
    if (!usageComplete) parts.push("(usage incomplete)");
    if (costUsd !== undefined) parts.push(formatUsdCost(costUsd));
  } else if (task.usage?.totalTokens !== undefined) parts.push(`${task.usage.totalTokens} tokens`);
  if (task.detail !== undefined) parts.push(`- ${task.detail}`);
  // Failed tasks can already carry the same report in the parent's wakeup detail.
  if (progress) {
    const report = `Unverified child progress: ${progress}`;
    if (!task.detail?.includes(report)) parts.push(`- ${report}`);
  }
  return sanitizeTerminalText(parts.join(" "))
    .replace(/\p{Bidi_Control}/gu, "")
    .replace(/[^\S ]+/gu, " ");
}

function renderBudget(budget: NonNullable<DelegationState["budget"]>) {
  const cost = budget.costComplete && budget.costUsd !== undefined ? formatUsdCost(budget.costUsd) : "unknown";
  return (
    `request budget: ${budget.modelCalls}/${budget.maxModelCalls ?? "uncapped"} model calls, ` +
    `${budget.totalTokens} tokens${budget.usageComplete ? "" : " (some calls reported no usage or were charged by reservation)"}` +
    `, cost ${cost}${budget.maxCostUsd === undefined ? "" : "/" + formatUsdCost(budget.maxCostUsd)}`
  );
}

/** 请求启动或结束时的整棵树与请求用量。 */
export function formatDelegationTree(state: DelegationState): string {
  const lines = [
    `request ${state.requestId} ${state.status}`,
    ...delegationOrder(state.tasks).map((task) => renderDelegationTask(task)),
  ];
  if (state.budget !== undefined) {
    lines.push(renderBudget(state.budget));
  }
  return lines.join("\n");
}

function renderRequest(request: DelegationRequest | DelegationState, label: string): string {
  const lines = [`${label} ${request.requestId} · ${request.status}`];
  if (request instanceof Object && "mainRunIds" in request && request.mainRunIds.length > 0) {
    lines.push(`  main Session Runs: ${request.mainRunIds.join(", ")}`);
  }
  for (const task of delegationOrder(request.tasks)) {
    lines.push(`  ${renderDelegationTask(task)}`);
  }
  if ("budget" in request && request.budget !== undefined) {
    lines.push("  " + renderBudget(request.budget));
  }
  return lines.join("\n");
}

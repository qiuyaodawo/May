import { createHash } from "node:crypto";
import { omitUndefined, type Tool } from "@sortedyuan/may/core";
import {
  createDelegatedTaskTools,
  createDelegationTool,
  createDelegationControlTools,
  type CoordinationPolicy,
  type CoordinationTask,
  type TaskExecutionContext,
} from "../index.js";
import type { SubagentRequest } from "./subagent-request.js";
import { MAIN_AGENT, MAIN_TASK_ID } from "./subagent-constants.js";
import { admissionFor } from "./subagent-admission.js";
import { stagesEnabled } from "./subagent-delivery.js";
import { canMessageSibling } from "./subagent-messaging.js";
import type { SubagentConfiguration } from "./subagents.js";

export function requestPolicy(
  config: SubagentConfiguration,
  version: string,
  active: () => SubagentRequest | undefined,
): CoordinationPolicy {
  const registered = (agent: string) => config.roles.some((role) => role.name === agent);
  const authorized = (parent: { agent: string }, child: { agent: string }) =>
    registered(child.agent) &&
    (parent.agent === MAIN_AGENT ||
      config.roles.find((role) => role.name === parent.agent)?.delegateTo.includes(child.agent) === true);
  const direct = (parent: CoordinationTask, child: CoordinationTask, id: string) =>
    stagesEnabled(config) &&
    active()?.requestId === id &&
    parent.id === child.parentTaskId &&
    authorized(parent, child);
  const sibling = (sender: CoordinationTask, recipient: CoordinationTask) =>
    canMessageSibling(config, sender, recipient);
  return {
    version,
    authorize: (task) => task.agent === MAIN_AGENT || registered(task.agent),
    authorizeDelegation: authorized,
    authorizeContinuation: (parent, child, input, id) =>
      direct(parent, child, id) && !!input.trim() && child.output?.partial === true,
    authorizeMessage: (sender, recipient, _message, id) =>
      direct(sender, recipient, id) || (active()?.requestId === id && sibling(sender, recipient)),
    canSendToWaitingTask: sibling,
    authorizeSteering: (parent, child, _input, id) => direct(parent, child, id),
  };
}

export function progressTool(request: SubagentRequest, id: string): Tool {
  return {
    name: "report_progress",
    description:
      "Replace your interim report for the parent with a short finding, verification status and artifact paths. This does not complete your task.",
    workspaceEffect: "read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["summary"],
      properties: { summary: { type: "string", minLength: 1, maxLength: 1024 } },
    },
    async execute(input, call) {
      call.signal.throwIfAborted();
      if (
        typeof input !== "object" ||
        input === null ||
        !("summary" in input) ||
        typeof input.summary !== "string" ||
        !input.summary.trim() ||
        input.summary.length > 1024
      )
        throw new TypeError("Expected a nonempty progress summary up to 1024 characters");
      request.recordProgress(id, input.summary);
      return { recorded: true };
    },
  };
}

export function requestTools(request: SubagentRequest, context: TaskExecutionContext, yielded: () => void): Tool[] {
  const config = request.host.options.configuration;
  const guarded = admissionFor(request.ledger).bind(context, MAIN_TASK_ID);
  const stages = stagesEnabled(config);
  const options = omitUndefined({
    agents: config.roles.map((role) => role.name),
    maxInputBytes: config.limits.maxInputBytes,
    background: config.background === true,
    waitPolicy: stages ? (config.scheduling?.waitPolicy ?? "all") : undefined,
    batchWindowMs: config.scheduling?.batchWindowMs,
  });
  const delegate = createDelegationTool(guarded, yielded, options);
  const status: Tool = {
    name: "delegation_status",
    description:
      "Check spendable resources after holds. Compare shared totals with main and delegation capacity. Missing limits are uncapped. Inspect child spending and unverified interim reports before adding work.",
    workspaceEffect: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async execute(_input, call) {
      call.signal.throwIfAborted();
      const { tasks, totals, capacity } = await request.currentStatus();
      return omitUndefined({
        ...capacity,
        blocked: totals.blocked,
        tasks: tasks.map((task) => {
          const { id, parentTaskId, status, accounting, progress, changedFiles, limitedBy, partial } = task;
          return omitUndefined({ id, parentTaskId, status, accounting, progress, changedFiles, limitedBy, partial });
        }),
      });
    },
  };
  if (!config.background && !stages) return [delegate, status];
  const check = createDelegatedTaskTools(guarded).filter((tool) => stages || tool.name === "check_delegated_task");
  return [
    delegate,
    status,
    ...check,
    ...(stages ? createDelegationControlTools(guarded, yielded, options) : []),
    {
      name: "cancel_delegated_task",
      description:
        "Request cancellation of an unneeded direct child and descendants. Effects are not rolled back. Inspect the final status before using its files.",
      workspaceEffect: "read",
      inputSchema: {
        type: "object",
        properties: { taskId: { type: "string" } },
        required: ["taskId"],
        additionalProperties: false,
      },
      async execute(input, call) {
        call.signal.throwIfAborted();
        if (typeof input !== "object" || input === null || !("taskId" in input) || typeof input.taskId !== "string")
          throw new TypeError("Expected taskId");
        const runtime = request.runtime;
        if (!runtime || !context.checkDelegatedTask) throw new Error("Cancellation unavailable");
        const child = await context.checkDelegatedTask(input.taskId);
        const task = runtime.snapshot().tasks.find((entry) => entry.id === child.id);
        if (!task || task.parentTaskId !== MAIN_TASK_ID || (!stages && task.backgroundFromTurn === undefined))
          throw new Error("Expected an eligible direct child");
        call.signal.throwIfAborted();
        if (["queued", "running", "waiting"].includes(task.status)) {
          const key = createHash("sha256").update(call.idempotencyKey).digest("hex");
          await runtime.cancel("cancel-" + key, child.id);
        }
        return context.checkDelegatedTask(child.id);
      },
    },
  ];
}

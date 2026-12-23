import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { type ApplicationExecution } from "@sortedyuan/may";
import { AsyncEventQueue, omitUndefined } from "@sortedyuan/may/core";
import { type ContextBudget, type ContextCompactionStrategy } from "@sortedyuan/may/context";
import {
  type Model,
  type RunBudget,
  type Tool,
  type TraceAttributes,
  type Tracer,
  type UserMessage,
} from "@sortedyuan/may/core";
import { createCodingTools, type CodingExecutionEnvironment, type FetchToolOptions } from "@sortedyuan/coding-tools";
import {
  CoordinationRuntime,
  createAttachedApplicationAgent,
  createDelegationTool,
  type CoordinationAgent,
  type CoordinationLimits,
  type CoordinationSnapshot,
  type CoordinationTask,
  type TaskExecution,
  type TaskExecutionContext,
  type TaskOutput,
} from "../index.js";
import { taskTurnInputId } from "../index.js";
import { FileCoordinationStore } from "../file-store.js";
import type { ApprovalDecision, PermissionPolicy } from "@sortedyuan/may/permissions";
import type { SessionEvent, SessionStore } from "@sortedyuan/may/session";
import type { SkillRegistry } from "@sortedyuan/may/skills";
import type {
  DelegationEvent,
  DelegationRequest,
  DelegationRun,
  DelegationState,
  DelegationTask,
  DelegationToolRecord,
  DelegationToolRecords,
} from "./delegation.js";
import { delegationInstructions } from "./subagent-instructions.js";
import { canMessageSibling } from "./subagent-messaging.js";
import { SharedWorkspaceFileGuard } from "./subagent-files.js";
import type { SubagentRequestLedger } from "./subagent-budget.js";
import type { SubagentRole } from "./subagents.js";
import { createChildAgent } from "./subagent-child-agent.js";
import {
  MAIN_AGENT,
  MAX_INDEXED_REQUESTS,
  MAX_TOOL_RECORDS,
  OUTPUT_LIMIT,
  SUBAGENT_VERSION,
  bounded,
} from "./subagent-constants.js";
import { SubagentRequest } from "./subagent-request.js";
import type { SubagentHostOptions, SubagentRequestPlan } from "./subagent-types.js";

export { MAIN_TASK_ID, MAIN_AGENT } from "./subagent-constants.js";
export type { DelegationHostBehavior, SubagentHostOptions, SubagentRequestPlan } from "./subagent-types.js";

/** @experimental */
export class SubagentHost {
  readonly options: SubagentHostOptions;
  /** 供 TUI、Web UI 与无头调用方使用的结构化委派事件。 */
  readonly events: AsyncIterable<DelegationEvent>;
  private readonly queue = new AsyncEventQueue<DelegationEvent>({
    maxBufferedValues: 1024,
    isDroppable: (event) => event.type === "delegation.updated",
  });
  private active: SubagentRequest | undefined;
  /** 最后一个请求的最终状态，请求结束后仍然可以查看。 */
  private lastState: DelegationState | undefined;
  private context: TaskExecutionContext | undefined;
  private turn: { requestYield(): void } | undefined;
  private readonly approvals = new Map<string, string>();
  /** @internal 持久请求索引，最新的排在前面。 */
  requests: DelegationRequest[] = [];
  private readonly fileGuard: SharedWorkspaceFileGuard;
  private closed = false;

  constructor(options: SubagentHostOptions) {
    this.options = options;
    this.fileGuard =
      options.fileGuard ??
      new SharedWorkspaceFileGuard(
        options.workspace,
        omitUndefined({ execution: options.execution, fetch: options.fetch }),
      );
    this.events = this.queue;
  }

  /** 主 Agent 系统指令中的实时协作部分。 */
  instructions(): string {
    return delegationInstructions(this.options.configuration, this.context !== undefined && this.turn !== undefined);
  }

  /** 当前主 Run 的委派工具；没有活动请求时为空。 */
  tools(): readonly Tool[] {
    const context = this.context;
    const turn = this.turn;
    if (context === undefined || turn === undefined) return [];
    return [
      createDelegationTool(context, () => turn.requestYield(), {
        agents: this.options.configuration.roles.map((role) => role.name),
        maxInputBytes: this.options.configuration.limits.maxInputBytes,
      }),
    ];
  }

  get isRunning(): boolean {
    return this.active !== undefined;
  }

  /** 启动一次用户请求；返回的 Run 以整次请求的结果结束。 */
  async start(plan: SubagentRequestPlan, mode: "submit" | "continue" = "submit"): Promise<DelegationRun> {
    if (this.closed) throw new Error("The sub-agent host is closed");
    if (this.active !== undefined) throw new Error("A sub-agent request is already active");
    const request = new SubagentRequest(this, plan, mode);
    this.active = request;
    try {
      await request.start();
    } catch (error) {
      await this.release(request);
      throw error;
    }
    return request.run;
  }

  /** @internal 当前请求的额度账本；没有活动请求时为 undefined。 */
  ledger(): SubagentRequestLedger | undefined {
    return this.active?.ledger;
  }

  async cancel(reason: string): Promise<boolean> {
    return (await this.active?.cancel(reason)) ?? false;
  }

  /** 读取持久请求索引，并核对被上个进程中断的请求。 */
  async initialize(): Promise<void> {
    this.requests = [...(await this.options.loadRequests())];
    await this.reconcile();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const request = this.active;
    try {
      if (request !== undefined) {
        await request.cancel(this.options.closingMessage ?? "The delegation host is closing");
        await request.waitForSettlement();
      }
    } finally {
      this.approvals.clear();
      this.queue.close();
    }
  }

  /** 批准或拒绝活动请求中子任务的工具请求。 */
  async resolveApproval(requestId: string, decision: ApprovalDecision): Promise<boolean> {
    const taskId = this.approvals.get(requestId);
    const runtime = this.active?.runtime;
    if (taskId === undefined || runtime === undefined) return false;
    return await runtime.resolveApproval(taskId, requestId, decision);
  }

  requestState(): DelegationState | undefined {
    return this.active?.state ?? this.lastState;
  }

  listRequests(): readonly DelegationRequest[] {
    return this.requests.map((request) => structuredClone(request));
  }

  /** 工作区此刻持有的子 Session，与它自己的 Session 并列。 */
  ownedSessions(): readonly string[] {
    const tasks = this.active?.state?.tasks ?? [];
    return tasks.filter((task) => task.sessionId !== this.options.sessionId).map((task) => task.sessionId);
  }

  async toolRecords(taskId: string): Promise<DelegationToolRecords> {
    const tasks = this.active?.state?.tasks ?? this.lastState?.tasks ?? [];
    const task = tasks.find((entry) => entry.id === taskId);
    if (task === undefined || task.sessionId === this.options.sessionId) {
      throw new Error(`Unknown sub-agent task: ${taskId}`);
    }
    return {
      taskId,
      sessionId: task.sessionId,
      ...toolRecords(await this.options.store.read(task.sessionId)),
    };
  }

  /**
   * 只读核对上个进程遗留的运行中请求。
   *
   * 持久的任务状态被报告为中断；停在非终态的任务表示结果未知，
   * 需要人工核对外部影响后记录结论。为了弄清未知结果，不会重放任何工具、
   * 模型调用或子任务 Run。
   */
  async reconcile(): Promise<void> {
    const pending = this.requests.filter((request) => request.status === "running");
    if (pending.length === 0) return;
    const reconciled: DelegationRequest[] = [];
    for (const request of pending) {
      let snapshot: CoordinationSnapshot | undefined;
      let detail: string | undefined;
      try {
        snapshot = await this.coordinationStore(request.requestId).inspect(request.requestId);
      } catch (error) {
        detail = error instanceof Error ? error.message : String(error);
      }
      const durable = snapshot;
      reconciled.push(
        durable === undefined
          ? {
              ...request,
              status: "interrupted",
              finishedAt: Date.now(),
              tasks: request.tasks.map((task) => ({
                ...task,
                status: "recovery-required",
                detail: detail ?? "没有留下可读的协调记录，任务结果未知",
              })),
            }
          : {
              ...request,
              status: "interrupted",
              finishedAt: Date.now(),
              mainRunIds: [...new Set([...request.mainRunIds, ...runIds(durable)])],
              tasks: durable.tasks.map((task) =>
                interruptedTask(this.projectTask(task, durable, new Map()), this.options.recoveryHint),
              ),
            },
      );
    }
    this.requests = [...reconciled, ...this.requests.filter((request) => request.status !== "running")].slice(
      0,
      MAX_INDEXED_REQUESTS,
    );
    await this.options.saveRequests(this.requests);
  }

  /**
   * 为一个中断的子任务记录已经核对的结论。
   *
   * 宿主说明核对结果；中断的任务不会被重放。
   */
  async resolveRecovery(
    requestId: string,
    taskId: string,
    finding: string,
    outcome: {
      readonly status: "completed" | "failed" | "cancelled";
      readonly detail: string;
      readonly output?: TaskOutput;
    },
  ): Promise<DelegationRequest> {
    const record = this.requests.find((request) => request.requestId === requestId);
    if (record === undefined) throw new Error(`Unknown sub-agent request: ${requestId}`);
    if (record.status === "running") {
      throw new Error("Cancel the running request before recording a recovery finding");
    }
    const store = this.coordinationStore(requestId);
    const runtime = await CoordinationRuntime.resume({
      id: requestId,
      store,
      agents: this.agents(),
      policy: this.policy(),
    });
    try {
      await runtime.resolveRecovery(
        `resolve-${requestId}-${taskId}-${randomUUID()}`,
        taskId,
        finding,
        outcome.status === "completed"
          ? { status: "completed", output: outcome.output ?? { text: outcome.detail } }
          : { status: outcome.status, detail: outcome.detail },
      );
    } finally {
      await runtime.close();
    }
    const snapshot = await store.inspect(requestId);
    const tasks =
      snapshot === undefined
        ? record.tasks.map((task) =>
            task.id === taskId ? { ...task, status: outcome.status, detail: outcome.detail } : task,
          )
        : snapshot.tasks.map((task) =>
            interruptedTask(this.projectTask(task, snapshot, new Map()), this.options.recoveryHint),
          );
    const updated: DelegationRequest = { ...record, tasks };
    this.requests = this.requests.map((request) => (request.requestId === requestId ? updated : request));
    await this.options.saveRequests(this.requests);
    return structuredClone(updated);
  }

  emit(event: DelegationEvent): void {
    this.queue.push(event);
  }

  trackApproval(requestId: string, taskId: string): void {
    this.approvals.set(requestId, taskId);
  }

  forgetApproval(requestId: string): void {
    this.approvals.delete(requestId);
  }

  directory(requestId: string): string {
    return join(resolve(this.options.dataDirectory), "subagents", requestId);
  }

  /** @internal 释放已结束的请求，下一次请求才可以开始。 */
  async release(request: SubagentRequest): Promise<void> {
    this.lastState = request.state;
    if (this.active === request) {
      this.active = undefined;
      this.context = undefined;
      this.turn = undefined;
    }
  }

  /** @internal 记录当前 Run 的主任务能力。 */
  bindTurn(context: TaskExecutionContext, turn: { requestYield(): void }): void {
    this.context = context;
    this.turn = turn;
  }

  /** @internal */
  projectTask(
    task: CoordinationTask,
    snapshot: CoordinationSnapshot,
    changedFiles: ReadonlyMap<string, readonly string[]>,
  ): DelegationTask {
    let depth = 0;
    let current: CoordinationTask | undefined = task;
    while (current !== undefined) {
      depth += 1;
      const parentId: string | undefined = current.parentTaskId;
      current = parentId === undefined ? undefined : snapshot.tasks.find((candidate) => candidate.id === parentId);
    }
    const files = task.files ?? [];
    const changed = changedFiles.get(task.id) ?? [];
    const budget = task.output?.budget;
    return omitUndefined({
      id: task.id,
      parentTaskId: task.parentTaskId,
      role: task.agent === MAIN_AGENT ? "main" : task.agent,
      depth,
      status: task.status,
      sessionId: task.sessionId,
      runId: task.output?.runId,
      files: files.length === 0 ? undefined : files,
      usage: task.output?.usage,
      budget: budget === undefined ? undefined : { modelCalls: budget.modelCalls, totalTokens: budget.totalTokens },
      output: task.output === undefined ? undefined : bounded(task.output.text, OUTPUT_LIMIT),
      detail: task.detail,
      changedFiles: changed.length === 0 ? undefined : changed,
    });
  }

  /** 一次请求图的协调存储；读取、核对与恢复都使用同一路径。 */
  coordinationStore(requestId: string): FileCoordinationStore {
    return new FileCoordinationStore(this.directory(requestId));
  }

  /** @internal 一次请求图的 agent；根任务持有主 Session。 */
  agents(mode: "submit" | "continue" = "submit"): Record<string, CoordinationAgent> {
    const agents: Record<string, CoordinationAgent> = { [MAIN_AGENT]: this.mainAgent(mode) };
    for (const role of this.options.configuration.roles) {
      agents[role.name] = createChildAgent(role, {
        options: this.options,
        fileGuard: this.fileGuard,
        activeRequest: () => this.active,
        roleModel: (target) => this.roleModel(target),
        depthOf: (task) => this.depthOf(task),
      });
    }
    return agents;
  }

  /** @internal 宿主对任务创建与委派的授权。 */
  policy() {
    const configuration = this.options.configuration;
    const sibling = (sender: CoordinationTask, recipient: CoordinationTask) =>
      canMessageSibling(configuration, sender, recipient);
    return {
      authorizeMessage: sibling,
      canSendToWaitingTask: sibling,
      version: this.options.version ?? SUBAGENT_VERSION,
      authorize: (task: { agent: string }) =>
        task.agent === MAIN_AGENT || configuration.roles.some((role) => role.name === task.agent),
      authorizeDelegation: (parent: { agent: string }, child: { agent: string }) =>
        parent.agent === MAIN_AGENT
          ? configuration.roles.some((role) => role.name === child.agent)
          : configuration.roles.find((role) => role.name === parent.agent)?.delegateTo.includes(child.agent) === true,
    };
  }

  /** @internal 一次请求图的执行限制。 */
  limits(): Partial<CoordinationLimits> {
    const limits = this.options.configuration.limits;
    return {
      maxConcurrent: limits.maxConcurrent,
      maxTasks: limits.maxTasks,
      maxDepth: limits.maxDepth,
      maxTaskTurns: limits.maxTaskTurns,
      maxDurationMs: limits.maxDurationMs,
      maxInputBytes: limits.maxInputBytes,
      maxOutputBytes: limits.maxOutputBytes,
    };
  }

  /** @internal 子 Agent 的模型：角色未声明 profile 时复用主会话模型与 effort。 */
  roleModel(role: SubagentRole): Model {
    return role.model === undefined ? this.options.model : (this.options.createRoleModel?.(role) ?? this.options.model);
  }

  private mainAgent(mode: "submit" | "continue"): CoordinationAgent {
    const options = this.options;
    return createAttachedApplicationAgent({
      version: options.version ?? SUBAGENT_VERSION,
      mode,
      read: (sessionId) => options.store.read(sessionId),
      // steering 输入已经带有 Session 自己的 inputId，沿用它作为本轮的持久身份。
      identity: (execution, turn) =>
        (turn.first ? this.active?.inputIdentity() : undefined) ?? taskTurnInputId(execution),
      attach: (execution) => {
        const turn = execution.task.turn ?? 0;
        return {
          submit: async (submitOptions) => {
            const run = await options.application.submit(submitOptions);
            this.active?.beginMainRun(run.id, turn, run.result);
            return run;
          },
          continue: async (continueOptions) => {
            const run = await options.application.continue(continueOptions);
            this.active?.beginMainRun(run.id, turn, run.result);
            return run;
          },
          resolveApproval: (requestId, decision) => options.application.resolveApproval(requestId, decision),
        };
      },
      submit: (execution, turn, context) => {
        const request = this.active;
        if (request === undefined) throw new Error("The sub-agent request is no longer active");
        this.bindTurn(context, turn);
        return request.submitOptions(turn);
      },
    });
  }

  private depthOf(task: CoordinationTask): number {
    const snapshot = this.active?.runtime?.snapshot();
    if (snapshot === undefined) return 1;
    let depth = 0;
    let current: CoordinationTask | undefined = task;
    while (current !== undefined) {
      depth += 1;
      const parentId: string | undefined = current.parentTaskId;
      current = parentId === undefined ? undefined : snapshot.tasks.find((candidate) => candidate.id === parentId);
    }
    return depth;
  }
}

function runIds(snapshot: CoordinationSnapshot): readonly string[] {
  return snapshot.tasks.flatMap((task) => (task.output?.runId === undefined ? [] : [task.output.runId]));
}

function interruptedTask(task: DelegationTask, recoveryHint = "核对外部影响后记录恢复结论"): DelegationTask {
  if (["completed", "failed", "cancelled", "recovery-required"].includes(task.status)) return task;
  return {
    ...task,
    status: "recovery-required",
    detail: `进程已结束，持久记录停在 ${task.status}，结果未知。${recoveryHint}`,
  };
}

function toolRecords(events: readonly SessionEvent[]): {
  records: readonly DelegationToolRecord[];
  truncated: boolean;
} {
  const records: DelegationToolRecord[] = [];
  let truncated = false;
  for (const event of events) {
    if (event.type !== "tool.completed" && event.type !== "tool.failed") continue;
    if (records.length >= MAX_TOOL_RECORDS) {
      truncated = true;
      break;
    }
    records.push({
      step: event.step,
      name: event.call.name,
      status: event.type === "tool.completed" ? "completed" : "failed",
      summary: bounded(event.type === "tool.completed" ? describe(event.output) : event.error.message, 300),
    });
  }
  return { records, truncated };
}

function describe(output: unknown): string {
  if (typeof output === "string") return output;
  try {
    return JSON.stringify(output) ?? String(output);
  } catch {
    return String(output);
  }
}

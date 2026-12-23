import type { AgentApplicationEvent } from "@sortedyuan/may";
import type { RunBudget, RunBudgetSnapshot, Usage } from "@sortedyuan/may/core";
import type { ApprovalDecision } from "@sortedyuan/may/permissions";

/** @experimental */
export type TaskStatus =
  "queued" | "running" | "waiting" | "cancelling" | "completed" | "failed" | "cancelled" | "recovery-required";

/**
 * 静态图节点或经过宿主校验的子任务。静态依赖必须全部成功。
 * @experimental
 */
export interface TaskSpec {
  readonly id: string;
  readonly agent: string;
  readonly input: string;
  readonly dependsOn?: readonly string[];
  /**
   * 本任务声明可以修改的工作区相对文件。共享同一个工作区的运行时在文件工具上强制执行；
   * 使用独立工作区的运行时只记录该声明。
   */
  readonly files?: readonly string[];
}

/** Only the explicit answer crosses task boundaries, never reasoning/model state.
 * @experimental
 */
export interface TaskOutput {
  readonly text: string;
  /** A voluntary stage result, not a final answer. Only a verified boundary can be continued. */
  readonly partial?: true;
  readonly runId?: string;
  readonly usage?: Usage;
  readonly budget?: RunBudgetSnapshot;
}

/** @experimental */
export interface DelegationWaitOptions {
  readonly waitPolicy?: "all" | "any" | "first-success" | "batch";
  /** Milliseconds after the first terminal result. Batch only, default 5000, maximum 60000. */
  readonly batchWindowMs?: number;
}

/** @experimental */
export interface TaskMessageSpec {
  readonly toTaskId: string;
  readonly text: string;
}

/** Durable task-addressed data. Sender and turn are stamped by the runtime.
 * @experimental
 */
export interface TaskMessage extends TaskMessageSpec {
  readonly id: string;
  readonly fromTaskId: string;
  readonly fromTurn: number;
  readonly deliveredTurn?: number;
}

/** @experimental */
export interface HandoffSpec {
  readonly agent: string;
  /** Explicit context summary, not a replacement for the original task input. */
  readonly input: string;
}

/** @experimental */
export interface TaskController {
  readonly agent: string;
  readonly agentVersion: string;
  readonly sessionId: string;
  readonly dispatchId: string;
  readonly sessionStartTurn: number;
  readonly turn: number;
}

/** @experimental */
export interface TaskHandoff {
  readonly commandId: string;
  readonly input: string;
  readonly from: TaskController;
  readonly to: TaskController;
}

/** The previous terminal attempt stays immutable; retry never rewrites its Session.
 * @experimental
 */
export interface TaskAttempt {
  readonly commandId: string;
  readonly finding: string;
  readonly task: Omit<CoordinationTask, "attempts">;
}

/** Host-only editing of never-submitted top-level graph nodes.
 * @experimental
 */
export interface TaskGraphChange {
  readonly add?: readonly TaskSpec[];
  readonly update?: readonly TaskSpec[];
  readonly remove?: readonly string[];
}

/** @experimental */
export interface TaskGraphRevision {
  readonly commandId: string;
  readonly change: TaskGraphChange;
  /** Full old nodes preserve replaced/removed dispatch identities. */
  readonly previous: readonly CoordinationTask[];
}

/** @experimental */
export interface CoordinationTask extends TaskSpec, DelegationWaitOptions {
  /** 本轮执行前保存的 adapter 恢复协议版本；旧记录可以省略。 */
  readonly recoveryVersion?: number;
  /** Zero-based attempt; absent in older journals means zero. */
  readonly attempt?: number;
  readonly attemptStartTurn?: number;
  readonly attempts?: readonly TaskAttempt[];
  /** Absent in initial fixed-graph journals; equivalent to turn zero. */
  readonly turn?: number;
  /** Global turn at which the current controller's fresh Session began. */
  readonly sessionStartTurn?: number;
  readonly handoffs?: readonly TaskHandoff[];
  /** Intent only. A durable source yield is required before changing controllers. */
  readonly pendingHandoff?: HandoffSpec & { readonly commandId: string; readonly agentVersion: string };
  readonly parentTaskId?: string;
  readonly createdByCommand?: string;
  /** Parent turn that started a child without a barrier. */
  readonly backgroundFromTurn?: number;
  /** Latest turn that committed a steering intent. */
  readonly steeringTurn?: number;
  /** Persisted before yielding; only direct children may be waited on. */
  readonly waitFor?: readonly string[];
  /** Absolute time persisted when the first member of a batch finishes. */
  readonly batchDeadline?: number;
  /** Children not included in the last wakeup. Explicitly wait for them to collect their results. */
  readonly pendingChildren?: readonly string[];
  /** Earlier stage results and the parent instructions that resumed this Session. */
  readonly continuations?: readonly {
    readonly commandId: string;
    readonly parentTurn: number;
    readonly turn: number;
    readonly input: string;
    readonly output: TaskOutput;
  }[];
  /** An explicit peer-message wait; mutually exclusive with a child wait. */
  readonly waitForMessages?: boolean;
  /** Reserved once before this turn's dispatch, including an empty inbox. */
  readonly inbox?: readonly string[];
  /** Immutable terminal children whose results form this turn's wakeup input. */
  readonly wakeFrom?: readonly string[];
  readonly dependsOn: readonly string[];
  readonly agentVersion: string;
  readonly dispatchId: string;
  readonly sessionId: string;
  readonly status: TaskStatus;
  readonly cancelRequested?: boolean;
  readonly output?: TaskOutput;
  readonly detail?: string;
  readonly limitedBy?: string;
}

/** @experimental */
export interface CoordinationLimits {
  readonly maxConcurrent: number;
  readonly maxTasks: number;
  readonly maxDurationMs?: number;
  readonly maxOutputBytes: number;
  readonly maxInputBytes?: number;
  readonly maxDepth?: number;
  readonly maxTaskTurns?: number;
  readonly maxMessages?: number;
  readonly maxMessageBytes?: number;
  readonly maxHandoffs?: number;
  readonly maxHandoffBytes?: number;
  /** Total attempts per task, including the initial attempt. */
  readonly maxAttempts?: number;
  readonly maxGraphChanges?: number;
  /** Per Run, not a shared token/cost budget. */
  readonly runBudget?: RunBudget;
}

/** @experimental */
export interface CoordinationSnapshot {
  readonly format: 1;
  readonly id: string;
  readonly revision: number;
  readonly policyVersion: string;
  readonly limits: CoordinationLimits;
  readonly startedAt?: number;
  readonly stopReason?: string;
  readonly tasks: readonly CoordinationTask[];
  /** Append-only envelopes; delivery reserves a message to exactly one turn. */
  readonly messages?: readonly TaskMessage[];
  readonly graphChanges?: readonly TaskGraphRevision[];
  /** Accepted host commands and their canonical payload, for idempotent retries. */
  readonly commands: Readonly<Record<string, string>>;
}

/** @experimental */
export interface TaskExecution {
  readonly telemetry?: import("@sortedyuan/may/core").TelemetryCorrelation;
  readonly coordinationId: string;
  readonly task: CoordinationTask;
  readonly dependencies: readonly { readonly taskId: string; readonly output: TaskOutput }[];
  readonly runBudget?: RunBudget;
  readonly messages?: readonly TaskMessage[];
  readonly wakeResults?: readonly {
    readonly taskId: string;
    readonly status: TaskStatus;
    readonly output?: TaskOutput;
    readonly detail?: string;
    readonly limitedBy?: string;
  }[];
}

/** @experimental */
export interface TaskExecutionContext {
  readonly signal: AbortSignal;
  report(event: AgentApplicationEvent): void;
  /** Host-stamped task/turn identity; never accepted from model arguments. */
  delegate?(
    commandId: string,
    tasks: readonly TaskSpec[],
    options?: DelegationWaitOptions & { readonly background?: boolean },
  ): Promise<{
    readonly taskIds: readonly string[];
    readonly deferred?: readonly { readonly id: string; readonly reason: string }[];
    readonly rejected?: readonly { readonly id: string; readonly reason: string }[];
  }>;
  waitForDelegatedTasks?(commandId: string, taskIds: readonly string[], options?: DelegationWaitOptions): Promise<void>;
  continueDelegatedTask?(commandId: string, taskId: string, input: string): Promise<void>;
  checkDelegatedTask?(taskId: string): Promise<DelegatedTaskStatus>;
  steerDelegatedTask?(commandId: string, taskId: string, input: string): Promise<{ readonly accepted: boolean }>;
  sendMessage?(commandId: string, message: TaskMessageSpec): Promise<{ readonly messageId: string }>;
  waitForMessages?(commandId: string): Promise<void>;
  handoff?(commandId: string, handoff: HandoffSpec): Promise<{ readonly taskId: string; readonly agent: string }>;
}

/** @experimental */
export type DelegatedTaskStatus = Pick<CoordinationTask, "id" | "status" | "output" | "detail" | "turn" | "limitedBy">;

/** @experimental */
export interface TaskYield {
  readonly yielded: true;
}

/** @experimental */
export type TaskRecovery =
  | { readonly status: "not-started" }
  | { readonly status: "completed"; readonly output: TaskOutput }
  | { readonly status: "yielded" }
  | { readonly status: "failed"; readonly detail: string; readonly limitedBy?: string }
  | { readonly status: "cancelled"; readonly detail: string }
  | { readonly status: "recovery-required"; readonly detail: string };

/** Trusted host adapter. recover must inspect durable evidence, never execute work.
 * @experimental
 */
export interface CoordinationAgent {
  readonly version: string;
  /** adapter 的持久请求身份协议，由 Runtime 在 dispatch 前保存。 */
  readonly recoveryVersion?: number;
  execute(execution: TaskExecution, context: TaskExecutionContext): Promise<TaskOutput | TaskYield>;
  recover(execution: TaskExecution): Promise<TaskRecovery>;
  /** Idempotent control delivery for detached work; acceptance is not an outcome proof. */
  cancel?(execution: TaskExecution): Promise<void>;
  steer?(execution: TaskExecution, inputId: string, input: string): Promise<boolean>;
  resolveApproval?(sessionId: string, requestId: string, decision: ApprovalDecision): Promise<boolean>;
}

/** Policy callbacks run inside state serialization. Do not await commands on the same runtime.
 * @experimental
 */
export interface CoordinationPolicy {
  /** Bump whenever execution authority or task routing changes. Checked on resume. */
  readonly version: string;
  authorize(task: Readonly<TaskSpec>, coordinationId: string): boolean | Promise<boolean>;
  /** Return a refusal reason to fail a queued turn before invoking its adapter. */
  checkDispatch?(
    task: Readonly<CoordinationTask>,
    coordinationId: string,
  ): string | undefined | Promise<string | undefined>;
  /** Default deny. Only direct children with a verified stage result may continue. */
  authorizeContinuation?(
    parent: Readonly<CoordinationTask>,
    child: Readonly<CoordinationTask>,
    input: string,
    coordinationId: string,
  ): boolean | Promise<boolean>;
  /** Default deny. Approval of a delegation tool does not bypass this policy. */
  authorizeDelegation?(
    parent: Readonly<CoordinationTask>,
    child: Readonly<TaskSpec>,
    coordinationId: string,
  ): boolean | Promise<boolean>;
  /** Default deny, independent of the sender's tool permission. */
  authorizeMessage?(
    sender: Readonly<CoordinationTask>,
    recipient: Readonly<CoordinationTask>,
    message: Readonly<TaskMessageSpec>,
    coordinationId: string,
  ): boolean | Promise<boolean>;
  /**
   * Opt into an empty-inbox wakeup when no potential sender remains.
   * Identify eligible peers without granting permission to send. Actual
   * messages still require authorizeMessage. Omit to wait for mail only.
   */
  canSendToWaitingTask?(sender: Readonly<CoordinationTask>, recipient: Readonly<CoordinationTask>): boolean;
  authorizeSteering?(
    parent: Readonly<CoordinationTask>,
    child: Readonly<CoordinationTask>,
    input: string,
    coordinationId: string,
  ): boolean | Promise<boolean>;
  /** Default deny; checked at acceptance and before target dispatch. */
  authorizeHandoff?(
    source: Readonly<TaskController>,
    target: Readonly<TaskSpec>,
    input: string,
    coordinationId: string,
  ): boolean | Promise<boolean>;
  /** Default deny. The host explicitly accepts any known effects of the previous attempt. */
  authorizeRetry?(
    task: Readonly<CoordinationTask>,
    finding: string,
    coordinationId: string,
  ): boolean | Promise<boolean>;
  /** Default deny. Nodes and the entire resulting graph are validated independently. */
  authorizeGraphRewrite?(change: Readonly<TaskGraphChange>, snapshot: CoordinationSnapshot): boolean | Promise<boolean>;
}

/** @experimental */
export type CoordinationEvent =
  | { readonly type: "state.changed"; readonly snapshot: CoordinationSnapshot }
  | {
      readonly type: "agent.event";
      readonly taskId: string;
      readonly sessionId: string;
      readonly event: AgentApplicationEvent;
    }
  | { readonly type: "runtime.failed"; readonly message: string };

/** One exclusive writer per coordination; acknowledgement must be durable.
 * @experimental
 */
export interface CoordinationJournal {
  read(): Promise<CoordinationSnapshot | undefined>;
  commit(snapshot: CoordinationSnapshot, expectedRevision: number): Promise<void>;
  close(): Promise<void>;
}

/** @experimental */
export interface CoordinationStore {
  acquire(id: string): Promise<CoordinationJournal>;
}

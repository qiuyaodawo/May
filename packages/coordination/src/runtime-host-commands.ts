import { randomUUID } from "node:crypto";
import { omitUndefined } from "@sortedyuan/may/core";
import type { ApprovalDecision } from "@sortedyuan/may/permissions";
import type { RuntimeCommandHost } from "./runtime-commands.js";
import {
  cancelTasks,
  deadlineExceeded,
  isDuplicate,
  pendingMessages,
  recoveredTask,
  replaceTask,
  taskById,
  taskSpec,
  taskSpecOf,
} from "./runtime-state.js";
import type { CoordinationSnapshot, CoordinationTask, TaskGraphChange, TaskRecovery } from "./types.js";
import { canonical, copy, freeze, name, validateGraph } from "./validation.js";

interface RuntimeHostCommandAccess extends RuntimeCommandHost {
  readonly started: boolean;
  recover(task: CoordinationTask): Promise<TaskRecovery>;
  abortCancelled(): void;
  cancelDetachedExecutions(force: boolean): Promise<void>;
}

export class RuntimeHostCommands {
  constructor(private readonly host: RuntimeHostCommandAccess) {}

  /** Cancels one task, or the entire graph when taskId is omitted. */
  cancel(commandId: string, taskId?: string): Promise<void> {
    return this.serial.run(async () => {
      this.assertOpen();
      name(commandId, "command id");
      const payload = canonical({ type: "cancel", taskId: taskId ?? null });
      if (this.duplicate(commandId, payload)) {
        await this.cancelDetachedExecutions(true);
        await this.pump();
        return;
      }
      if (taskId !== undefined) this.task(taskId);
      const next = this.cancelState(taskId, "Cancelled by host");
      await this.save({ ...next, commands: { ...next.commands, [commandId]: payload } });
      this.abortCancelled();
      await this.cancelDetachedExecutions(true);
      await this.pump();
    });
  }

  /** Host reconciliation records a verified terminal outcome, never retries work. */
  resolveRecovery(
    commandId: string,
    taskId: string,
    finding: string,
    outcome: Extract<TaskRecovery, { status: "completed" | "failed" | "cancelled" }>,
  ): Promise<void> {
    // Normalize before queuing so caller mutation cannot change the accepted command.
    const resolution = copy(outcome);
    return this.serial.run(async () => {
      this.assertOpen();
      name(commandId, "command id");
      if (typeof finding !== "string" || !finding.trim()) throw new Error("Verified recovery finding is required");
      if (!["completed", "failed", "cancelled"].includes(resolution.status))
        throw new Error("Recovery must record a terminal outcome");
      const payload = canonical({ type: "resolve", taskId, finding, outcome: resolution });
      if (this.duplicate(commandId, payload)) return;
      const status = this.task(taskId).status;
      const suspended = !this.started && this.active.size === 0 && ["queued", "waiting"].includes(status);
      if (status !== "recovery-required" && !suspended) throw new Error("Task does not require recovery");
      const { waitFor: _wait, waitForMessages: _messages, pendingHandoff: _handoff, ...verified } = this.task(taskId);
      const task = recoveredTask(this.state, verified, resolution, false);
      await this.save({
        ...this.replace({ ...task, detail: finding }),
        commands: { ...this.state.commands, [commandId]: payload },
      });
      await this.pump();
    });
  }

  async resolveApproval(taskId: string, requestId: string, decision: ApprovalDecision): Promise<boolean> {
    this.assertOpen();
    const task = this.task(taskId);
    if (!this.active.has(taskId) || task.status !== "running") return false;
    return (await this.requireAgent(task.agent).resolveApproval?.(task.sessionId, requestId, decision)) ?? false;
  }

  /** Explicitly authorizes a new attempt; does not retry any uncertain execution. */
  retryTask(commandId: string, taskId: string, finding: string): Promise<void> {
    return this.serial.run(async () => {
      this.assertOpen();
      name(commandId, "command id");
      if (
        typeof finding !== "string" ||
        !finding.trim() ||
        Buffer.byteLength(finding, "utf8") > this.state.limits.maxOutputBytes
      )
        throw new Error("A bounded verified retry finding is required");
      const payload = canonical({ type: "retry", taskId, finding });
      if (this.duplicate(commandId, payload)) return;
      this.assertHostMutationAllowed();
      const task = this.task(taskId);
      if (!["failed", "cancelled"].includes(task.status) || this.active.has(taskId))
        throw new Error("Only a verified failed/cancelled task can be retried; reconcile unknown effects first");
      if ((task.attempt ?? 0) + 1 >= (this.state.limits.maxAttempts ?? 3)) throw new Error("Task exceeds maxAttempts");
      if ((task.turn ?? 0) + 1 >= (this.state.limits.maxTaskTurns ?? 16))
        throw new Error("No task turn remains for retry");
      if (task.parentTaskId !== undefined && this.task(task.parentTaskId).status !== "waiting")
        throw new Error("A delegated task can only retry while its parent is still waiting");
      if (this.pendingMessages(taskId).length)
        throw new Error("Retry cannot transfer unreceived messages to a new attempt");
      const descendants = new Set([taskId]);
      for (let changed = true; changed;) {
        changed = false;
        for (const child of this.state.tasks)
          if (child.parentTaskId && descendants.has(child.parentTaskId) && !descendants.has(child.id)) {
            descendants.add(child.id);
            changed = true;
          }
      }
      if (
        this.state.tasks.some(
          (child) =>
            child.id !== taskId &&
            descendants.has(child.id) &&
            (!["completed", "failed", "cancelled"].includes(child.status) || this.active.has(child.id)),
        )
      )
        throw new Error("Retry requires all owned descendants to have verified terminal outcomes");
      if (
        this.state.tasks.some(
          (consumer) =>
            consumer.wakeFrom?.includes(taskId) ||
            (consumer.dependsOn.includes(taskId) &&
              (consumer.inbox !== undefined || (consumer.turn ?? 0) > 0 || consumer.attempts?.length)),
        )
      )
        throw new Error("Task outcome has already been reserved or submitted to a consumer");
      if (
        (await this.policy.authorizeRetry?.(task, finding, this.state.id)) !== true ||
        (await this.policy.authorize(taskSpec(task), this.state.id)) !== true
      )
        throw new Error("Retry authorization denied");
      this.assertHostMutationAllowed();
      const { attempts = [], ...previous } = task;
      const turn = (task.turn ?? 0) + 1;
      const next: CoordinationTask = {
        ...taskSpec(task),
        dependsOn: [...task.dependsOn],
        agentVersion: task.agentVersion,
        dispatchId: randomUUID(),
        sessionId: randomUUID(),
        turn,
        sessionStartTurn: turn,
        attempt: (task.attempt ?? 0) + 1,
        attemptStartTurn: turn,
        attempts: [...attempts, { commandId, finding, task: previous }],
        status: "queued",
        ...omitUndefined({
          parentTaskId: task.parentTaskId,
          createdByCommand: task.createdByCommand,
          backgroundFromTurn: task.backgroundFromTurn,
        }),
      };
      await this.save({ ...this.replace(next), commands: { ...this.state.commands, [commandId]: payload } });
      await this.pump();
    });
  }

  /** Atomic host-only graph editing. Submitted nodes and their identities are immutable. */
  rewriteGraph(commandId: string, requested: TaskGraphChange): Promise<void> {
    const change = freeze(copy(requested));
    return this.serial.run(async () => {
      this.assertOpen();
      name(commandId, "command id");
      if (
        !change ||
        typeof change !== "object" ||
        Object.keys(change).some((key) => !["add", "update", "remove"].includes(key))
      )
        throw new Error("Graph change accepts only add, update and remove");
      for (const value of [change.add, change.update, change.remove])
        if (value !== undefined && !Array.isArray(value)) throw new Error("Graph change operations must be arrays");
      const add = change.add ?? [],
        update = change.update ?? [],
        remove = change.remove ?? [];
      const ids = [...add.map((task) => task.id), ...update.map((task) => task.id), ...remove];
      for (const id of ids) name(id, "changed task id");
      if (!ids.length || ids.length > this.state.limits.maxTasks || new Set(ids).size !== ids.length)
        throw new Error("Graph change must contain bounded distinct task ids");
      const payload = canonical({ type: "rewrite-graph", change });
      if (this.duplicate(commandId, payload)) return;
      this.assertHostMutationAllowed();
      if ((this.state.graphChanges?.length ?? 0) >= (this.state.limits.maxGraphChanges ?? 32))
        throw new Error("Coordination exceeds maxGraphChanges");
      const oldIds = new Set(
        (this.state.graphChanges ?? []).flatMap((revision) => revision.previous.map((task) => task.id)),
      );
      for (const spec of add)
        if (this.state.tasks.some((task) => task.id === spec.id) || oldIds.has(spec.id))
          throw new Error(`Task id already exists in graph history: ${spec.id}`);
      const touched = new Set([...update.map((task) => task.id), ...remove]);
      const previous = [...touched].map((id) => this.task(id));
      for (const task of previous) {
        if (
          task.status !== "queued" ||
          task.parentTaskId !== undefined ||
          task.createdByCommand !== undefined ||
          (task.turn ?? 0) !== 0 ||
          task.inbox !== undefined ||
          task.cancelRequested ||
          task.output ||
          task.waitFor ||
          task.waitForMessages ||
          task.pendingHandoff ||
          task.handoffs?.length ||
          task.attempts?.length ||
          this.active.has(task.id)
        )
          throw new Error(`Only pristine queued top-level tasks may be rewritten: ${task.id}`);
        if (
          this.state.tasks.some(
            (other) =>
              other.parentTaskId === task.id || other.waitFor?.includes(task.id) || other.wakeFrom?.includes(task.id),
          ) ||
          this.state.messages?.some((message) => message.fromTaskId === task.id || message.toTaskId === task.id)
        )
          throw new Error(`Task has durable ownership, wait or mailbox references: ${task.id}`);
        if ((await this.recover(task)).status !== "not-started")
          throw new Error(`Task has submitted or uncertain execution history: ${task.id}`);
      }
      // Lifetime task quota counts removed nodes too, so edits cannot recycle the quota.
      const removedCount = (this.state.graphChanges ?? []).reduce(
        (sum, revision) => sum + (revision.change.remove?.length ?? 0),
        0,
      );
      if (this.state.tasks.length + removedCount + add.length > this.state.limits.maxTasks)
        throw new Error("Graph change exceeds the lifetime maxTasks quota");
      const specs = [...this.state.tasks.filter((task) => !touched.has(task.id)), ...add, ...update];
      validateGraph(specs, this.state.limits.maxTasks, this.state.limits.maxInputBytes);
      if ((await this.policy.authorizeGraphRewrite?.(change, this.snapshot())) !== true)
        throw new Error("Graph rewrite authorization denied");
      const fresh = new Map<string, CoordinationTask>();
      for (const spec of [...add, ...update]) {
        const agent = this.agents.get(spec.agent);
        if (!agent) throw new Error(`Unknown agent: ${spec.agent}`);
        if ((await this.policy.authorize(spec, this.state.id)) !== true)
          throw new Error(`Task authorization denied: ${spec.id}`);
        fresh.set(spec.id, {
          ...taskSpecOf(spec),
          agentVersion: agent.version,
          dispatchId: randomUUID(),
          sessionId: randomUUID(),
          turn: 0,
          status: "queued",
        });
      }
      this.assertHostMutationAllowed();
      await this.save({
        ...this.state,
        tasks: [
          ...this.state.tasks.filter((task) => !remove.includes(task.id)).map((task) => fresh.get(task.id) ?? task),
          ...add.map((spec) => {
            const task = fresh.get(spec.id);
            if (task === undefined) throw new Error(`Missing prepared task "${spec.id}"`);
            return task;
          }),
        ],
        graphChanges: [...(this.state.graphChanges ?? []), { commandId, change, previous }],
        commands: { ...this.state.commands, [commandId]: payload },
      });
      await this.pump();
    });
  }

  get state(): CoordinationSnapshot {
    return this.host.state;
  }

  private get serial(): RuntimeCommandHost["serial"] {
    return this.host.serial;
  }

  private get agents(): RuntimeCommandHost["agents"] {
    return this.host.agents;
  }

  private get policy(): RuntimeCommandHost["policy"] {
    return this.host.policy;
  }

  private get active(): RuntimeCommandHost["active"] {
    return this.host.active;
  }

  private get started(): boolean {
    return this.host.started;
  }

  private assertOpen(): void {
    this.host.assertOpen();
  }

  private assertHostMutationAllowed(): void {
    this.assertOpen();
    if (this.state.stopReason) throw new Error("Stopped coordination cannot accept new work");
    if (deadlineExceeded(this.state)) throw new Error("Coordination deadline exceeded");
  }

  private requireAgent(name: string) {
    const agent = this.agents.get(name);
    if (agent === undefined) throw new Error(`Unknown agent: ${name}`);
    return agent;
  }

  private task(id: string): CoordinationTask {
    return taskById(this.state, id);
  }

  private replace(task: CoordinationTask): CoordinationSnapshot {
    return replaceTask(this.state, task);
  }

  private duplicate(commandId: string, payload: string): boolean {
    return isDuplicate(this.state, commandId, payload);
  }

  private pendingMessages(taskId: string) {
    return pendingMessages(this.state, taskId);
  }

  private snapshot(): CoordinationSnapshot {
    return freeze(copy(this.state));
  }

  private recover(task: CoordinationTask): Promise<TaskRecovery> {
    return this.host.recover(task);
  }

  private cancelState(taskId: string | undefined, reason: string): CoordinationSnapshot {
    return cancelTasks(this.state, taskId, reason);
  }

  private abortCancelled(): void {
    this.host.abortCancelled();
  }

  private cancelDetachedExecutions(force: boolean): Promise<void> {
    return this.host.cancelDetachedExecutions(force);
  }

  private save(state: CoordinationSnapshot): Promise<void> {
    return this.host.save(state);
  }

  private pump(): Promise<void> {
    return this.host.pump();
  }
}

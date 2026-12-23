import { randomUUID } from "node:crypto";
import { omitUndefined, type AsyncStateSerializer } from "@sortedyuan/may/core";
import { childWaitOptions, withChildWait } from "./runtime-child-waits.js";
import { continueChild } from "./runtime-continuation.js";
import {
  controller,
  deadlineExceeded,
  handoffCount,
  isDuplicate,
  pendingMessages,
  replaceTask,
  taskById,
  taskSpec,
  taskSpecOf,
} from "./runtime-state.js";
import type { RuntimeCommandHost } from "./runtime-command-host.js";
import type {
  CoordinationPolicy,
  CoordinationSnapshot,
  CoordinationTask,
  DelegationWaitOptions,
  HandoffSpec,
  TaskExecution,
  TaskExecutionContext,
  TaskMessageSpec,
  TaskSpec,
} from "./types.js";
import { canonical, copy, freeze, name, validateGraph, validateHandoff, validateMessage } from "./validation.js";

export class RuntimeTaskCommands {
  constructor(private readonly host: RuntimeCommandHost) {}

  bind(task: CoordinationTask): Omit<TaskExecutionContext, "signal" | "report"> {
    const taskId = task.id;
    const turn = task.turn ?? 0;
    return {
      delegate: (commandId, tasks, options) => this.delegate(taskId, turn, commandId, tasks, options),
      waitForDelegatedTasks: (commandId, ids, options) =>
        this.waitForDelegatedTasks(taskId, turn, commandId, ids, options),
      continueDelegatedTask: (commandId, childId, input) =>
        this.serial.run(() =>
          continueChild(this.host, () => this.activeSender(taskId, turn), commandId, childId, input),
        ),
      checkDelegatedTask: (childId) => this.checkDelegatedTask(taskId, turn, childId),
      steerDelegatedTask: (commandId, childId, input) =>
        this.steerDelegatedTask(taskId, turn, commandId, childId, input),
      sendMessage: (commandId, message) => this.sendMessage(taskId, turn, commandId, message),
      waitForMessages: (commandId) => this.waitForMessages(taskId, turn, commandId),
      handoff: (commandId, spec) => this.handoff(taskId, turn, commandId, spec),
    };
  }

  private get state(): CoordinationSnapshot {
    return this.host.state;
  }

  private get serial(): AsyncStateSerializer {
    return this.host.serial;
  }

  private get active(): RuntimeCommandHost["active"] {
    return this.host.active;
  }

  private get agents(): RuntimeCommandHost["agents"] {
    return this.host.agents;
  }

  private get policy(): CoordinationPolicy {
    return this.host.policy;
  }

  private get closing(): boolean {
    return this.host.closing;
  }

  private assertOpen(): void {
    this.host.assertOpen();
  }

  private save(state: CoordinationSnapshot): Promise<void> {
    return this.host.save(state);
  }

  private execution(task: CoordinationTask): TaskExecution {
    return this.host.execution(task);
  }

  private pump(): Promise<void> {
    return this.host.pump();
  }

  private fail(error: unknown): void {
    this.host.fail(error);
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

  /** Only reachable through a capability bound to an active task and turn. */
  private delegate(
    parentId: string,
    turn: number,
    commandId: string,
    specs: readonly TaskSpec[],
    options: DelegationWaitOptions & { readonly background?: boolean } = {},
  ): Promise<{ taskIds: readonly string[] }> {
    const children = copy(specs);
    const background = options.background === true;
    const requested = { ...options };
    return this.serial.run(async () => {
      this.assertOpen();
      name(commandId, "command id");
      const parent = this.task(parentId);
      if (
        !this.active.has(parentId) ||
        parent.status !== "running" ||
        parent.cancelRequested ||
        (parent.turn ?? 0) !== turn
      )
        throw new Error("Delegation capability is no longer active");
      const wait = childWaitOptions(requested);
      if (background && requested.waitPolicy !== undefined)
        throw new Error("Cannot combine background delegation and a child wait");
      const payload = canonical({
        type: "delegate",
        parentId,
        turn,
        children,
        ...wait,
        ...(background ? { background } : {}),
      });
      if (this.duplicate(commandId, payload)) return { taskIds: children.map((task) => task.id) };
      if (parent.pendingHandoff) throw new Error("Task has a pending handoff");
      let depth = 0;
      let ancestor: CoordinationTask | undefined = parent;
      while (ancestor) {
        depth++;
        ancestor = ancestor.parentTaskId === undefined ? undefined : this.task(ancestor.parentTaskId);
      }
      if (depth > (this.state.limits.maxDepth ?? 4)) throw new Error("Delegation exceeds maxDepth");
      validateGraph(children, this.state.limits.maxTasks, this.state.limits.maxInputBytes);
      const updated = background
        ? parent
        : withChildWait(
            parent,
            children.map((task) => task.id),
            wait,
            this.state,
          );
      if (children.some((task) => task.dependsOn?.length))
        throw new Error("Delegated children must be independent; parent waits must not create dependency cycles");
      const graphHistory = this.state.graphChanges ?? [];
      if (
        this.state.tasks.length +
          graphHistory.reduce((sum, revision) => sum + (revision.change.remove?.length ?? 0), 0) +
          children.length >
        this.state.limits.maxTasks
      )
        throw new Error("Delegation exceeds the lifetime maxTasks quota");
      if (
        children.some((child) => graphHistory.some((revision) => revision.previous.some((old) => old.id === child.id)))
      )
        throw new Error("Delegation cannot reuse a historical task id");
      validateGraph([...this.state.tasks, ...children], this.state.limits.maxTasks, this.state.limits.maxInputBytes);
      const records: CoordinationTask[] = [];
      for (const child of children) {
        const agent = this.agents.get(child.agent);
        if (!agent) throw new Error(`Unknown agent: ${child.agent}`);
        const safeChild = freeze(copy(child));
        if (
          (await this.policy.authorizeDelegation?.(parent, safeChild, this.state.id)) !== true ||
          (await this.policy.authorize(safeChild, this.state.id)) !== true
        )
          throw new Error(`Delegation authorization denied: ${child.id}`);
        records.push({
          ...taskSpecOf(safeChild),
          parentTaskId: parentId,
          createdByCommand: commandId,
          ...(background ? { backgroundFromTurn: turn } : {}),
          agentVersion: agent.version,
          dispatchId: randomUUID(),
          sessionId: randomUUID(),
          turn: 0,
          status: "queued",
        });
      }
      if (this.closing || this.active.get(parentId)?.controller.signal.aborted)
        throw new Error("Delegation cancelled before commit");
      if (deadlineExceeded(this.state)) throw new Error("Coordination deadline exceeded before delegation commit");
      await this.save({
        ...this.replace(updated),
        tasks: [...this.replace(updated).tasks, ...records],
        commands: { ...this.state.commands, [commandId]: payload },
      });
      if (background) void this.serial.run(() => this.pump()).catch((error: unknown) => this.fail(error));
      // Barrier delegation waits until Core has durably yielded a complete step.
      return { taskIds: records.map((task) => task.id) };
    });
  }

  private waitForDelegatedTasks(
    parentId: string,
    turn: number,
    commandId: string,
    taskIds: readonly string[],
    options: DelegationWaitOptions = {},
  ): Promise<void> {
    const ids = copy(taskIds);
    const requested = { ...options };
    return this.serial.run(async () => {
      const parent = this.activeSender(parentId, turn);
      const wait = childWaitOptions(requested);
      name(commandId, "command id");
      const payload = canonical({ type: "wait-children", parentId, turn, ids, ...wait });
      if (this.duplicate(commandId, payload)) return;
      const updated = withChildWait(parent, ids, wait, this.state);
      for (const id of ids) this.ownedChild(parentId, id);
      await this.save({ ...this.replace(updated), commands: { ...this.state.commands, [commandId]: payload } });
    });
  }

  private checkDelegatedTask(parentId: string, turn: number, childId: string) {
    return this.serial.run(() => {
      this.activeSender(parentId, turn);
      const { id, status, output, detail, limitedBy, turn: childTurn } = this.ownedChild(parentId, childId);
      return freeze(copy({ id, status, ...omitUndefined({ output, detail, limitedBy, turn: childTurn }) }));
    });
  }

  private async steerDelegatedTask(parentId: string, turn: number, commandId: string, childId: string, input: string) {
    const delivery = await this.serial.run(async () => {
      const parent = this.activeSender(parentId, turn);
      name(commandId, "command id");
      const child = this.ownedChild(parentId, childId);
      if (
        typeof input !== "string" ||
        input.trim() === "" ||
        Buffer.byteLength(input) > (this.state.limits.maxMessageBytes ?? 16_384)
      ) {
        throw new TypeError("Invalid steering input or byte limit exceeded");
      }
      const steer = this.agents.get(child.agent)?.steer;
      if (steer === undefined || child.status !== "running" || child.cancelRequested || !this.active.has(child.id)) {
        throw new Error("Child task is not accepting steering");
      }
      if ((await this.policy.authorizeSteering?.(parent, child, input, this.state.id)) !== true) {
        throw new Error("Steering authorization denied");
      }
      this.activeSender(parentId, turn);
      const payload = canonical({ type: "steer", parentId, turn, childId, dispatchId: child.dispatchId, input });
      if (!this.duplicate(commandId, payload)) {
        await this.save({
          ...this.replace({ ...parent, steeringTurn: turn }),
          commands: { ...this.state.commands, [commandId]: payload },
        });
      }
      return { steer, execution: this.execution(child) };
    });
    return { accepted: await delivery.steer(delivery.execution, commandId, input) };
  }

  private ownedChild(parentId: string, childId: string): CoordinationTask {
    const child = this.task(childId);
    if (child.parentTaskId !== parentId) throw new Error("Task is not a direct delegated child");
    return child;
  }

  private pendingMessages(taskId: string) {
    return pendingMessages(this.state, taskId);
  }

  private activeSender(taskId: string, turn: number): CoordinationTask {
    this.assertOpen();
    const task = this.task(taskId);
    const active = this.active.get(taskId);
    if (
      !active ||
      active.controller.signal.aborted ||
      task.status !== "running" ||
      task.cancelRequested ||
      (task.turn ?? 0) !== turn
    ) {
      throw new Error("Task capability is no longer active");
    }
    if (deadlineExceeded(this.state)) {
      throw new Error("Coordination deadline exceeded before task command");
    }
    return task;
  }

  private sendMessage(
    senderId: string,
    turn: number,
    commandId: string,
    spec: TaskMessageSpec,
  ): Promise<{ messageId: string }> {
    const input = freeze(copy(spec));
    return this.serial.run(async () => {
      const sender = this.activeSender(senderId, turn);
      name(commandId, "command id");
      validateMessage(input, this.state.limits.maxMessageBytes ?? 16_384);
      if (Object.keys(input).some((key) => !["toTaskId", "text"].includes(key)))
        throw new Error("Message accepts only toTaskId and text");
      const payload = canonical({ type: "send-message", senderId, turn, message: input });
      if (this.duplicate(commandId, payload)) return { messageId: commandId };
      if (sender.pendingHandoff) throw new Error("Task has a pending handoff");
      const recipient = this.task(input.toTaskId);
      if (senderId === recipient.id) throw new Error("Peer messages must target another task");
      if (
        recipient.cancelRequested ||
        recipient.pendingHandoff ||
        !["queued", "running", "waiting"].includes(recipient.status)
      )
        throw new Error("Message recipient is not accepting messages");
      if ((this.state.messages?.length ?? 0) >= (this.state.limits.maxMessages ?? 1024))
        throw new Error("Coordination exceeds maxMessages");
      if ((await this.policy.authorizeMessage?.(sender, recipient, input, this.state.id)) !== true)
        throw new Error("Message authorization denied");
      this.activeSender(senderId, turn);
      await this.save({
        ...this.state,
        messages: [...(this.state.messages ?? []), { ...input, id: commandId, fromTaskId: senderId, fromTurn: turn }],
        commands: { ...this.state.commands, [commandId]: payload },
      });
      await this.pump();
      return { messageId: commandId };
    });
  }

  private waitForMessages(taskId: string, turn: number, commandId: string): Promise<void> {
    return this.serial.run(async () => {
      const task = this.activeSender(taskId, turn);
      name(commandId, "command id");
      const payload = canonical({ type: "wait-messages", taskId, turn });
      if (this.duplicate(commandId, payload)) return;
      if (task.pendingHandoff) throw new Error("Task has a pending handoff");
      if (task.waitFor?.length) throw new Error("Cannot combine a message wait with a child wait in one turn");
      if (turn + 1 >= (this.state.limits.maxTaskTurns ?? 16))
        throw new Error("No task turn remains to receive messages");
      await this.save({
        ...this.replace({ ...task, waitForMessages: true }),
        commands: { ...this.state.commands, [commandId]: payload },
      });
    });
  }

  private handoff(
    taskId: string,
    turn: number,
    commandId: string,
    spec: HandoffSpec,
  ): Promise<{ taskId: string; agent: string }> {
    const input = freeze(copy(spec));
    return this.serial.run(async () => {
      const task = this.activeSender(taskId, turn);
      name(commandId, "command id");
      validateHandoff(input, this.state.limits.maxHandoffBytes ?? 16_384);
      if (Object.keys(input).some((key) => !["agent", "input"].includes(key)))
        throw new Error("Handoff accepts only agent and input");
      const payload = canonical({ type: "handoff", taskId, turn, handoff: input });
      if (this.duplicate(commandId, payload)) return { taskId, agent: input.agent };
      if (task.pendingHandoff) throw new Error("Task has a pending handoff");
      if (
        task.waitFor?.length ||
        task.waitForMessages ||
        this.state.tasks.some(
          (child) => child.parentTaskId === taskId && !["completed", "failed", "cancelled"].includes(child.status),
        )
      ) {
        throw new Error("Handoff cannot overlap a wait or unfinished children");
      }
      // Mail approved for the old controller must not silently cross an authority boundary.
      if (this.pendingMessages(taskId).length) throw new Error("Receive pending messages before handoff");
      if (input.agent === task.agent) throw new Error("Handoff must select a different agent");
      const targetAgent = this.agents.get(input.agent);
      if (!targetAgent) throw new Error(`Unknown agent: ${input.agent}`);
      if (handoffCount(task) >= (this.state.limits.maxHandoffs ?? 4)) throw new Error("Task exceeds maxHandoffs");
      if (turn + 1 >= (this.state.limits.maxTaskTurns ?? 16)) throw new Error("No task turn remains for handoff");
      const target = taskSpec(task, input.agent);
      if (
        (await this.policy.authorizeHandoff?.(freeze(controller(task)), target, input.input, this.state.id)) !== true ||
        (await this.policy.authorize(target, this.state.id)) !== true ||
        (task.parentTaskId !== undefined &&
          (await this.policy.authorizeDelegation?.(this.task(task.parentTaskId), target, this.state.id)) !== true)
      ) {
        throw new Error("Handoff authorization denied");
      }
      this.activeSender(taskId, turn);
      await this.save({
        ...this.replace({ ...task, pendingHandoff: { ...input, commandId, agentVersion: targetAgent.version } }),
        commands: { ...this.state.commands, [commandId]: payload },
      });
      return { taskId, agent: input.agent };
    });
  }
}

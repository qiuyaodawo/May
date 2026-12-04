import type { AgentApplication, AgentRun } from "@sortedyuan/may";
import type { GoalController } from "@sortedyuan/goals";
import type { SessionSteerOptions, SessionSteeringInput, SessionSubmitOptions } from "@sortedyuan/may/session";
import { omitUndefined, RunCancelledError } from "@sortedyuan/may/core";
import type { SubagentHost, SubagentRequestPlan } from "@sortedyuan/coordination/delegation/host";
import type { GitCheckpoint } from "@sortedyuan/git-workspace";
import type { HistoryMemoryService } from "@sortedyuan/history-memory";
import type { ContextCompactionResult } from "@sortedyuan/may/context";
import { requestMainRunIds, startGitRequest, type GitRequestController } from "./git-request.js";
import { requestRecord } from "./plugins/application.js";
import { FollowUpQueue } from "./follow-up-queue.js";
import type { MaybeCodeRun } from "./events.js";

type Request = SubagentRequestPlan &
  (
    | { readonly mode: "submit"; readonly options: SessionSubmitOptions }
    | { readonly mode: "continue" }
    | { readonly mode: "steer"; readonly inputId: string }
  );

interface InputOperations {
  readonly isRunning: () => boolean;
  readonly closed: () => boolean;
  readonly updatingModel: () => boolean;
  readonly modelUpdateFailure: () => unknown;
  readonly goals: () => GoalController | undefined;
  readonly subagents: () => SubagentHost | undefined;
  readonly compaction: () => Promise<ContextCompactionResult> | undefined;
  readonly historyMemory: () => HistoryMemoryService["memory"];
  readonly trackBackground: (operation: Promise<unknown>) => void;
  readonly pushGitCheckpoint: (checkpoint: GitCheckpoint) => void;
}

export class MaybeCodeApplicationInput {
  readonly followUps = new FollowUpQueue();
  private inputTail: Promise<void> = Promise.resolve();
  private steeringCancellation: Promise<void> = Promise.resolve();
  private inputOperations = 0;
  private inputEpoch = 0;
  private currentRun: MaybeCodeRun | undefined;

  constructor(
    private readonly agent: AgentApplication,
    private readonly gitRequest: GitRequestController,
    private readonly operations: InputOperations,
  ) {}

  get busy(): boolean {
    return this.inputOperations > 0 || this.currentRun !== undefined;
  }

  get hasRun(): boolean {
    return this.currentRun !== undefined;
  }

  enqueueFollowUp(message: string) {
    if (this.operations.closed()) throw new Error("MaybeCode is closed");
    const item = this.followUps.enqueue(message);
    if (!this.operations.isRunning()) this.operations.trackBackground(this.drainFollowUps());
    return item;
  }

  private drainFollowUps(): Promise<void> {
    const epoch = this.inputEpoch;
    if (this.operations.closed() || !this.followUps.first()) return Promise.resolve();
    return this.serialize(async () => {
      if (
        this.operations.closed() ||
        this.currentRun ||
        this.agent.isRunning ||
        this.operations.goals()?.isRunning ||
        this.operations.subagents()?.isRunning ||
        this.operations.compaction() ||
        epoch !== this.inputEpoch
      )
        return;
      const item = this.followUps.first();
      if (!item) return;
      this.followUps.cancel(item.id);
      const run = this.track(
        await this.startRequest({
          mode: "submit",
          input: item.message,
          record: item.message,
          options: { input: item.message },
        }),
      );
      if (epoch !== this.inputEpoch) run.cancel("Follow-up cancelled during startup");
    }, true);
  }

  submit(options: SessionSubmitOptions): Promise<MaybeCodeRun> {
    const epoch = this.inputEpoch;
    return this.serialize(async () => {
      if (epoch !== this.inputEpoch) throw new RunCancelledError("Input cancelled before execution");
      options.signal?.throwIfAborted();
      const run = this.currentRun;
      const compaction = this.operations.compaction();
      const goals = this.operations.goals();
      const goalPause = goals?.isRunning ? goals.pause("Paused for a new user message") : undefined;
      if (run || compaction) {
        this.operations.historyMemory().cancelRequest();
        this.agent.cancel("Interrupted by a new user message");
        await this.operations.subagents()?.cancel("Interrupted by a new user message");
      }
      await this.agent.cancelSteeringInputs("Replaced by a new user message");
      await goalPause;
      await Promise.allSettled([...(run ? [run.result] : []), ...(compaction ? [compaction] : [])]);
      if (epoch !== this.inputEpoch) throw new RunCancelledError("Input cancelled before execution");
      options.signal?.throwIfAborted();
      const next = this.track(
        await this.startRequest({
          mode: "submit",
          input: options.input,
          record: requestRecord(options.input),
          options,
          ...omitUndefined({
            runBudget: options.runBudget,
            shouldYield: options.shouldYield,
            signal: options.signal,
            traceAttributes: options.traceAttributes,
          }),
        }),
      );
      if (epoch !== this.inputEpoch) {
        next.cancel("Input cancelled during startup");
        await next.result.catch(() => undefined);
      }
      return next;
    });
  }

  steer(options: SessionSteerOptions): Promise<SessionSteeringInput> {
    const epoch = this.inputEpoch;
    return this.serialize(async () => {
      if (epoch !== this.inputEpoch) throw new RunCancelledError("Input cancelled before acceptance");
      await this.steeringCancellation;
      const input = await this.agent.steer(options);
      if (epoch !== this.inputEpoch) {
        await this.steeringCancellation;
      } else if (
        input.status === "idle" &&
        !this.operations.goals()?.isRunning &&
        this.operations.subagents()?.isRunning !== true
      ) {
        const run = this.track(await this.startSteering(input));
        if (epoch !== this.inputEpoch) run.cancel("Input cancelled during startup");
      }
      const updated = this.agent.listSteeringInputs().find((item) => item.inputId === input.inputId);
      if (!updated) throw new Error(`Steering input ${input.inputId} is missing after acceptance`);
      return updated;
    });
  }

  serialize<T>(operation: () => Promise<T>, allowClosed = false): Promise<T> {
    this.inputOperations++;
    const result = this.inputTail.then(() => {
      if (this.operations.closed() && !allowClosed) throw new Error("MaybeCode is closed");
      if (this.operations.updatingModel()) throw new Error("Finish the model update before submitting input");
      const failure = this.operations.modelUpdateFailure();
      if (failure !== undefined)
        throw new Error("Model update failed; retry the model update before continuing", { cause: failure });
      return operation();
    });
    const settled = () => {
      this.inputOperations--;
    };
    this.inputTail = result.then(settled, settled);
    return result;
  }

  private track(run: MaybeCodeRun): MaybeCodeRun {
    this.currentRun = run;
    const settled = async (completed: boolean) => {
      if (this.currentRun !== run) return;
      this.currentRun = undefined;
      await this.resumeSteering();
      if (completed) await this.drainFollowUps();
    };
    this.operations.trackBackground(
      run.result.then(
        () => settled(true),
        () => settled(false),
      ),
    );
    return run;
  }

  async resumeSteering(): Promise<void> {
    if (
      this.operations.closed() ||
      this.operations.updatingModel() ||
      this.operations.modelUpdateFailure() !== undefined ||
      !this.agent.listSteeringInputs().some((input) => input.status === "idle")
    )
      return;
    const epoch = this.inputEpoch;
    await this.serialize(async () => {
      if (
        this.operations.closed() ||
        epoch !== this.inputEpoch ||
        this.agent.isRunning ||
        this.operations.goals()?.isRunning ||
        this.operations.subagents()?.isRunning
      )
        return;
      await this.steeringCancellation;
      if (this.operations.closed() || epoch !== this.inputEpoch) return;
      const input = this.agent.listSteeringInputs().find((item) => item.status === "idle");
      if (input) this.track(await this.startSteering(input));
    }, true);
  }

  retry(): Promise<MaybeCodeRun> {
    if (this.operations.goals()?.isRunning) throw new Error("Pause the goal before retrying a run");
    if (this.operations.subagents()?.isRunning === true)
      throw new Error("Wait for the current request to finish, or cancel it, before retrying");
    return this.serialize(async () =>
      this.track(
        await this.startRequest({
          mode: "continue",
          input: "",
          record: "Retry the latest failed Run of this Session",
        }),
      ),
    );
  }

  cancel(reason?: string): boolean {
    this.inputEpoch++;
    this.followUps.clear();
    const subagents = this.operations.subagents();
    const request = subagents?.isRunning === true;
    if (request) this.operations.trackBackground(subagents.cancel(reason ?? "Cancelled by user"));
    const pending =
      this.inputOperations > 0 ||
      this.agent.listSteeringInputs().some((input) => input.status === "pending" || input.status === "idle");
    this.steeringCancellation = this.agent.cancelSteeringInputs(reason);
    this.operations.trackBackground(this.steeringCancellation);
    this.operations.historyMemory().cancelRequest();
    if (this.operations.goals()?.interrupt(reason)) return true;
    return this.agent.cancel(reason) || pending || request;
  }

  pendingOperations(closeAgent: () => Promise<void>): readonly Promise<void>[] {
    return [this.steeringCancellation, closeAgent(), this.inputTail];
  }

  private startSteering(input: SessionSteeringInput): Promise<MaybeCodeRun> {
    return this.startRequest({
      mode: "steer",
      input: input.message,
      inputId: input.inputId,
      record: `Steering input ${input.inputId}`,
    });
  }

  private startRequest(plan: Request): Promise<MaybeCodeRun> {
    return startGitRequest(
      this.gitRequest,
      this.agent.sessionId,
      () => this.startRequestRun(plan),
      this.operations.pushGitCheckpoint,
      async (runId) => (await this.agent.branchPositions()).find((position) => position.runId === runId)?.positionSeq,
      async (firstRunId) => requestMainRunIds(await this.agent.history(), firstRunId),
    );
  }

  private async startRequestRun(plan: Request): Promise<MaybeCodeRun> {
    const subagents = this.operations.subagents();
    if (subagents !== undefined) {
      return subagents.start(
        omitUndefined({
          input: plan.input,
          record: plan.record,
          inputId: plan.mode === "steer" ? plan.inputId : undefined,
          runBudget: plan.runBudget,
          shouldYield: plan.shouldYield,
          signal: plan.signal,
          traceAttributes: plan.traceAttributes,
        }),
        plan.mode === "continue" ? "continue" : "submit",
      );
    }
    if (plan.mode === "continue") return this.plainRun(await this.agent.retry());
    if (plan.mode === "steer") return this.plainRun(await this.agent.startSteeringInput(plan.inputId));
    return this.plainRun(await this.agent.submit(plan.options));
  }

  private plainRun(run: AgentRun): MaybeCodeRun {
    const sessionId = this.agent.sessionId;
    return {
      id: run.id,
      requestId: `run-${run.id}`,
      result: run.result,
      ...omitUndefined({ traceContext: run.traceContext }),
      cancel: (reason?: string) => run.cancel(reason),
      runs: async () => [{ runId: run.id, sessionId, turn: 0, result: await run.result }],
    };
  }
}

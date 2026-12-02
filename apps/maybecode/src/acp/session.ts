import { MaxStepsExceededError, RunCancelledError, type UserMessage } from "@sortedyuan/may/core";
import type { ApprovalRequest } from "@sortedyuan/may/permissions";
import type { MaybeCodeController } from "../controller.js";
import { RpcError, type RpcPeer, isRecord } from "./protocol.js";
import { chunk, runUpdate, sendUpdate } from "./updates.js";

export class AcpSession {
  private turn: AbortController | undefined;
  private failure: unknown;
  private readonly relay: Promise<void>;
  private readonly approvals = new Set<Promise<void>>();
  private readonly completedRuns = new Set<string>();
  private readonly runWaiters = new Map<string, () => void>();

  constructor(
    readonly app: MaybeCodeController,
    private readonly peer: RpcPeer,
  ) {
    this.relay = this.relayEvents().catch((error: unknown) => {
      this.failure = error;
      this.cancel();
    });
  }

  get hasActiveTurn(): boolean {
    return this.turn !== undefined;
  }

  get modes() {
    return {
      currentModeId: this.app.application.agentMode,
      availableModes: [
        { id: "build", name: "Build", description: "Implement changes using approved tools" },
        { id: "plan", name: "Plan", description: "Inspect the workspace and write the session plan" },
      ],
    };
  }

  async prompt(input: UserMessage): Promise<{ stopReason: string }> {
    if (this.turn) throw new RpcError(-32602, "A prompt is already running in this session");
    if (this.failure !== undefined) throw this.failure;
    const turn = new AbortController();
    this.turn = turn;
    try {
      const run = await this.app.submit({ input, signal: turn.signal });
      const result = await run.result;
      await this.waitForRunRelay(run.id);
      if (this.failure !== undefined) throw this.failure;
      return { stopReason: result.finishReason === "yielded" ? "max_turn_requests" : "end_turn" };
    } catch (error) {
      if (this.failure !== undefined) throw this.failure;
      if (turn.signal.aborted || error instanceof RunCancelledError) return { stopReason: "cancelled" };
      if (error instanceof MaxStepsExceededError) return { stopReason: "max_turn_requests" };
      throw error;
    } finally {
      turn.abort();
      this.turn = undefined;
    }
  }

  cancel(): void {
    if (!this.turn) return;
    this.turn.abort(new RunCancelledError("Cancelled by ACP client"));
    this.app.cancel("Cancelled by ACP client");
  }

  async steer(input: UserMessage): Promise<{ outcome: string; reason?: string }> {
    if (!this.turn || this.turn.signal.aborted || !this.app.isRunning)
      return { outcome: "promptRequired", reason: "noRunningTurn" };
    const accepted = await this.app.steer?.({ input });
    return accepted?.status === "pending" || accepted?.status === "delivered"
      ? { outcome: "injected" }
      : { outcome: "promptRequired", reason: "noRunningTurn" };
  }

  async close(): Promise<void> {
    this.cancel();
    try {
      await this.app.close();
    } finally {
      await this.relay;
      await Promise.all(this.approvals);
    }
  }

  private async relayEvents(): Promise<void> {
    const text = new Set<string>();
    for await (const item of this.app.events) {
      if (item.type === "run.event") {
        const event = item.event;
        if (event.type === "model.text.delta") text.add(event.runId);
        if (event.type === "model.completed") {
          if (!text.has(event.runId)) {
            for (const part of event.message.content) {
              if (part.type === "text")
                sendUpdate(this.peer, this.app.sessionId, chunk("agent_message_chunk", part.text));
            }
          }
          text.delete(event.runId);
        }
        if (event.type === "run.failed" || event.type === "run.cancelled") text.delete(event.runId);
        const update = runUpdate(event);
        if (update) sendUpdate(this.peer, this.app.sessionId, update);
        if (
          event.type === "run.completed" ||
          event.type === "run.yielded" ||
          event.type === "run.failed" ||
          event.type === "run.cancelled"
        ) {
          this.markRunRelayed(event.runId);
        }
      }
      const observed = item.type === "delegation.event" ? item.event : item;
      if (observed.type === "permission.event" && observed.event.type === "approval.requested") {
        const task = this.requestApproval(observed.event.request)
          .catch((error: unknown) => {
            this.failure = error;
            this.cancel();
          })
          .finally(() => this.approvals.delete(task));
        this.approvals.add(task);
      }
    }
    for (const resolve of this.runWaiters.values()) resolve();
    this.runWaiters.clear();
  }

  private markRunRelayed(runId: string): void {
    this.completedRuns.add(runId);
    const resolve = this.runWaiters.get(runId);
    if (resolve !== undefined) {
      this.runWaiters.delete(runId);
      resolve();
    }
  }

  private waitForRunRelay(runId: string): Promise<void> {
    if (this.completedRuns.has(runId) || this.failure !== undefined) {
      this.completedRuns.delete(runId);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.runWaiters.set(runId, () => {
        this.completedRuns.delete(runId);
        resolve();
      });
    });
  }

  private async requestApproval(request: ApprovalRequest): Promise<void> {
    const signal = this.turn?.signal;
    if (!signal || signal.aborted) return;
    const response = await this.peer.request(
      "session/request_permission",
      {
        sessionId: this.app.sessionId,
        toolCall: { toolCallId: request.context.toolCallId, title: request.tool.name, rawInput: request.input },
        options: [
          { optionId: "allow", name: "Allow once", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      },
      signal,
    );
    if (signal.aborted) return;
    const outcome = isRecord(response) ? response.outcome : undefined;
    const allowed = isRecord(outcome) && outcome.outcome === "selected" && outcome.optionId === "allow";
    await this.app.resolveApproval(request.id, allowed ? "allow" : "deny");
  }
}

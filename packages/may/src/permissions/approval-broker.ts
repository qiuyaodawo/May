import {
  AsyncEventQueue,
  endTraceSpan,
  FatalToolExecutionError,
  omitUndefined,
  RunCancelledError,
  startTraceSpan,
  type Tracer,
} from "../core/index.js";
import {
  endPermissionSpan,
  errorMessage,
  normalizeDecision,
  sameScope,
  toReason,
  type NormalizedDecision,
} from "./decision.js";
import { PermissionDeniedError, PermissionExecutorClosedError } from "./errors.js";
import { validateRuleOptions, type PermissionRuleManager } from "./rule-manager.js";
import type {
  ApprovalDecision,
  ApprovalDenialOptions,
  ApprovalRequest,
  ApprovalResolveOptions,
  PermissionCheck,
  PermissionEvent,
  PermissionEventPayload,
  PermissionEventSink,
  PermissionPolicy,
} from "./types.js";

interface PendingApproval {
  request: ApprovalRequest;
  definitionKey: string;
  outcome: NormalizedDecision;
  resolving: boolean;
  resolve(result: ApprovalResolution): void;
  reject(error: unknown): void;
  removeAbortListener(): void;
}

export class ApprovalBroker {
  private readonly eventQueue = new AsyncEventQueue<PermissionEvent>();
  readonly events: AsyncIterable<PermissionEvent> = this.eventQueue;
  private readonly pending = new Map<string, PendingApproval>();
  private eventSink: PermissionEventSink | undefined;
  private seq = 0;

  constructor(
    private readonly tracer: Tracer | undefined,
    private readonly rules: PermissionRuleManager,
    private readonly policy: PermissionPolicy,
    private readonly checkExecution: (check: PermissionCheck) => void,
  ) {}

  async waitForApproval(
    check: PermissionCheck,
    outcome: NormalizedDecision,
    definitionKey: string,
  ): Promise<ApprovalResolution> {
    const span = startTraceSpan(this.tracer, "may.permission.approval_wait", {
      ...(check.context.traceContext === undefined ? {} : { parent: check.context.traceContext }),
      attributes: {
        "may.step": check.context.step,
        "may.tool.name": check.tool.name,
        "may.tool.call_id": check.context.toolCallId,
      },
    });
    try {
      const result = await this.requestApproval(check, outcome, definitionKey);
      endTraceSpan(span, {
        status: "ok",
        attributes: { "may.permission.approval": result.decision },
      });
      return result;
    } catch (error) {
      endPermissionSpan(span, error, check.context.signal);
      throw error;
    }
  }

  setEventSink(sink: PermissionEventSink | undefined): void {
    this.eventSink = sink;
  }

  async resolve(
    requestId: string,
    decision: ApprovalDecision,
    options?: ApprovalResolveOptions | ApprovalDenialOptions,
  ): Promise<boolean> {
    if (
      decision !== "allow" &&
      decision !== "allow-session" &&
      decision !== "allow-persistent" &&
      decision !== "deny"
    ) {
      throw new TypeError(`Invalid approval decision: ${String(decision)}`);
    }

    const pending = this.pending.get(requestId);
    if (pending === undefined || pending.resolving) return false;
    if (decision === "allow-session" && pending.request.grantKey === undefined) {
      throw new TypeError(`Approval request "${requestId}" does not define a session grant key`);
    }
    if (decision === "allow-persistent") {
      if (pending.request.persistent === undefined) {
        throw new TypeError(`Approval request "${requestId}" does not allow persistent rules`);
      }
      validateRuleOptions(options);
      options = Object.freeze(
        omitUndefined({
          createdBy: options.createdBy,
          expiresAt: options.expiresAt,
        }),
      );
    }

    let feedback: string | undefined;
    if (decision === "deny" && options !== undefined && "feedback" in options && options.feedback !== undefined) {
      if (typeof options.feedback !== "string") throw new TypeError("Approval feedback must be a string");
      feedback = options.feedback.trim() === "" ? undefined : options.feedback;
    }
    pending.resolving = true;
    const persistent = options !== undefined && "createdBy" in options ? options : undefined;
    return this.resolvePending(requestId, decision, pending, persistent, feedback);
  }

  close(reason?: string): Promise<void> {
    const pendingApprovals = [...this.pending.entries()];
    this.pending.clear();
    for (const [, pending] of pendingApprovals) pending.removeAbortListener();
    return this.closePending(pendingApprovals, reason);
  }

  private async requestApproval(
    check: PermissionCheck,
    outcome: NormalizedDecision,
    definitionKey: string,
  ): Promise<ApprovalResolution> {
    const request: ApprovalRequest = Object.freeze({
      ...check,
      id: createApprovalId(),
      createdAt: Date.now(),
      ...(outcome.grantKey === undefined || outcome.requireApproval ? {} : { grantKey: outcome.grantKey }),
      ...(!this.rules.enabled || outcome.persistent === undefined || outcome.requireApproval
        ? {}
        : {
            persistent: Object.freeze({ ...outcome.persistent, definitionKey }),
          }),
    });

    let pending: PendingApproval | undefined;
    const approval = new Promise<ApprovalResolution>((resolve, reject) => {
      const onAbort = () => {
        if (!this.pending.delete(request.id)) return;

        check.context.signal.removeEventListener("abort", onAbort);
        const reason = toReason(check.context.signal.reason);
        const payload: PermissionEventPayload =
          reason === undefined
            ? { type: "approval.cancelled", requestId: request.id }
            : { type: "approval.cancelled", requestId: request.id, reason };
        void this.emit(payload).then(() => reject(new RunCancelledError(reason)), reject);
      };
      pending = {
        request,
        definitionKey,
        outcome,
        resolving: false,
        resolve,
        reject,
        removeAbortListener: () => {
          check.context.signal.removeEventListener("abort", onAbort);
        },
      };

      this.pending.set(request.id, pending);
      check.context.signal.addEventListener("abort", onAbort, { once: true });
    });

    try {
      const [, result] = await Promise.all([this.emit({ type: "approval.requested", request }), approval]);
      return result;
    } catch (error) {
      if (this.pending.delete(request.id)) {
        pending?.removeAbortListener();
        pending?.reject(error);
      }
      throw error;
    }
  }

  private async resolvePending(
    requestId: string,
    decision: ApprovalDecision,
    pending: PendingApproval,
    options: ApprovalResolveOptions | undefined,
    feedback: string | undefined,
  ): Promise<boolean> {
    try {
      this.checkExecution(pending.request);
      let ruleId: string | undefined;
      if (decision === "allow-session" || decision === "allow-persistent") {
        const current = normalizeDecision(await this.policy(pending.request));
        this.checkExecution(pending.request);
        if (current.decision === "deny" || current.requireApproval || !sameScope(current, pending.outcome)) {
          throw new PermissionDeniedError(pending.request.tool.name);
        }
        const rules = await this.rules.matchingRules(pending.request, current, pending.definitionKey);
        this.checkExecution(pending.request);
        await this.rules.rejectDenied(pending.request, current, rules);
        if (decision === "allow-persistent") {
          if (options === undefined) throw new TypeError("Persistent approval requires rule options");
          ruleId = await this.rules.persistApproval(pending.request, current, pending.definitionKey, options);
        }
      }
      await this.emit({ type: "approval.resolved", requestId, decision, ...omitUndefined({ feedback }) });
      this.checkExecution(pending.request);
      if (this.pending.get(requestId) !== pending) return false;
      this.pending.delete(requestId);
      pending.removeAbortListener();
      pending.resolve(omitUndefined({ decision, ruleId, feedback }));
      return true;
    } catch (error) {
      if (this.pending.get(requestId) === pending) {
        this.pending.delete(requestId);
        pending.removeAbortListener();
      }
      pending.reject(error);
      throw error;
    }
  }

  private async closePending(approvals: Array<[string, PendingApproval]>, reason: string | undefined): Promise<void> {
    let failed = false;
    let failure: unknown;

    for (const [requestId, pending] of approvals) {
      const payload: PermissionEventPayload =
        reason === undefined
          ? { type: "approval.cancelled", requestId }
          : { type: "approval.cancelled", requestId, reason };
      try {
        await this.emit(payload);
        pending.reject(new PermissionExecutorClosedError(reason));
      } catch (error) {
        pending.reject(error);
        if (!failed) {
          failed = true;
          failure = error;
        }
      }
    }

    this.eventQueue.close();
    if (failed) throw failure;
  }

  async emit(payload: PermissionEventPayload): Promise<void> {
    const event: PermissionEvent = {
      ...payload,
      seq: ++this.seq,
      timestamp: Date.now(),
    };
    try {
      await this.eventSink?.(event);
    } catch (error) {
      throw new FatalToolExecutionError(
        `Permission event persistence failed: ${errorMessage(error)}`,
        error instanceof Error ? { cause: error } : undefined,
      );
    }
    if (payload.type === "approval.requested" && !this.pending.has(payload.request.id)) return;
    this.eventQueue.push(event);
  }
}

/** @experimental */
export interface ApprovalResolution {
  readonly decision: ApprovalDecision;
  readonly ruleId?: string;
  readonly feedback?: string;
}

function createApprovalId(): string {
  return `approval_${crypto.randomUUID()}`;
}

import {
  directToolExecutor,
  endTraceSpan,
  FatalToolExecutionError,
  freezeToolInput,
  omitUndefined,
  RunCancelledError,
  startTraceSpan,
  type ToolExecution,
  type ToolExecutor,
  type Tracer,
} from "../core/index.js";

import {
  endPermissionSpan,
  errorMessage,
  immutableCheck,
  normalizeDecision,
  permissionDefinitionKey,
  sameScope,
  throwIfAborted,
  type NormalizedDecision,
} from "./decision.js";
import { ApprovalBroker, type ApprovalResolution } from "./approval-broker.js";
import { PermissionDeniedError, PermissionExecutorClosedError } from "./errors.js";
import { PermissionRuleManager } from "./rule-manager.js";
import type {
  ApprovalDecision,
  ApprovalDenialOptions,
  ApprovalResolveOptions,
  CreatePermissionRuleOptions,
  PermissionCheck,
  PermissionEvent,
  PermissionEventSink,
  PermissionPolicy,
} from "./types.js";
import type { PermissionRuleStore, PersistentPermissionRule } from "./rules.js";

export { permissionDefinitionKey } from "./decision.js";
export type { ApprovalResolution } from "./approval-broker.js";

/** @experimental */
export interface PermissionToolExecutorOptions {
  policy: PermissionPolicy;
  beforeCheck?: (check: PermissionCheck) => void | Promise<void>;
  executor?: ToolExecutor;
  ruleStore?: PermissionRuleStore;
  /** 与 Agent runtime 共享的可选 tracer。 */
  tracer?: Tracer;
}

/** @experimental */
export class PermissionToolExecutor implements ToolExecutor {
  readonly events: AsyncIterable<PermissionEvent>;

  private readonly policy: PermissionPolicy;
  private readonly beforeCheck: PermissionToolExecutorOptions["beforeCheck"];
  private readonly executor: ToolExecutor;
  private readonly tracer: Tracer | undefined;
  private readonly rules: PermissionRuleManager;
  private readonly approvals: ApprovalBroker;
  private readonly sessionGrants = new Map<string, Set<string>>();
  private closed = false;

  constructor(options: PermissionToolExecutorOptions) {
    this.policy = options.policy;
    this.beforeCheck = options.beforeCheck;
    this.executor = options.executor ?? directToolExecutor;
    this.tracer = options.tracer;
    this.rules = new PermissionRuleManager(
      options.ruleStore,
      (check) => this.policy(check),
      (check) => this.evaluatePolicy(check),
      () => this.throwIfClosed(),
      (check) => this.checkExecution(check),
      (payload) => this.approvals.emit(payload),
    );
    this.approvals = new ApprovalBroker(
      this.tracer,
      this.rules,
      (check) => this.policy(check),
      (check) => this.checkExecution(check),
    );
    this.events = this.approvals.events;
  }

  async execute<TInput, TOutput>(execution: ToolExecution<TInput, TOutput>): Promise<TOutput> {
    try {
      this.throwIfClosed();
      throwIfAborted(execution.context.signal);
      execution = Object.freeze({ ...execution, input: freezeToolInput(execution.input) });

      const check = immutableCheck(execution);
      const definitionKey = permissionDefinitionKey(check.tool);
      await this.beforeCheck?.(check);
      this.checkExecution(check);
      const outcome = await this.evaluatePolicy(check);

      this.throwIfClosed();
      throwIfAborted(execution.context.signal);

      if (outcome.decision === "deny")
        throw new PermissionDeniedError(check.tool.name, omitUndefined({ reason: outcome.reason }));
      const rules = await this.rules.matchingRules(check, outcome, definitionKey);
      this.checkExecution(check);
      await this.rules.rejectDenied(check, outcome, rules);
      let pendingSessionGrant: { readonly grantKey: string; readonly definitionKey: string } | undefined;
      if (outcome.decision === "ask") {
        const allowedRule = outcome.requireApproval ? undefined : rules.find((rule) => rule.decision === "allow");
        const granted =
          !outcome.requireApproval &&
          outcome.grantKey !== undefined &&
          this.sessionGrants.get(outcome.grantKey)?.has(sessionDefinitionKey(outcome, definitionKey)) === true;
        if (allowedRule !== undefined) {
          await this.rules.useRule(allowedRule, check);
          await this.rules.recheckRule(check, outcome, definitionKey, allowedRule.id);
        } else if (!granted) {
          const approval = await this.approvals.waitForApproval(check, outcome, definitionKey);
          if (approval.decision === "deny") {
            throw new PermissionDeniedError(execution.tool.name, omitUndefined({ feedback: approval.feedback }));
          }
          await this.recheckApproval(check, outcome, definitionKey, approval);
          if (approval.decision === "allow-session" && outcome.grantKey !== undefined) {
            pendingSessionGrant = {
              grantKey: outcome.grantKey,
              definitionKey: sessionDefinitionKey(outcome, definitionKey),
            };
          }
        }
      }

      this.throwIfClosed();
      throwIfAborted(execution.context.signal);
      if (permissionDefinitionKey(execution.tool) !== definitionKey) {
        throw new PermissionDeniedError(check.tool.name);
      }
      if (pendingSessionGrant !== undefined) {
        const definitions = this.sessionGrants.get(pendingSessionGrant.grantKey) ?? new Set<string>();
        definitions.add(pendingSessionGrant.definitionKey);
        this.sessionGrants.set(pendingSessionGrant.grantKey, definitions);
      }
    } catch (error) {
      if (
        error instanceof PermissionDeniedError ||
        error instanceof RunCancelledError ||
        error instanceof FatalToolExecutionError
      ) {
        throw error;
      }
      throw fatalPermissionError(execution.tool.name, error);
    }

    return this.executor.execute(execution);
  }

  private async evaluatePolicy(check: PermissionCheck): Promise<NormalizedDecision> {
    const span = startTraceSpan(this.tracer, "may.permission.check", {
      ...(check.context.traceContext === undefined ? {} : { parent: check.context.traceContext }),
      attributes: {
        "may.step": check.context.step,
        "may.tool.name": check.tool.name,
        "may.tool.call_id": check.context.toolCallId,
      },
    });
    try {
      const outcome = normalizeDecision(await this.policy(check));
      endTraceSpan(span, {
        status: "ok",
        attributes: { "may.permission.decision": outcome.decision },
      });
      return outcome;
    } catch (error) {
      endPermissionSpan(span, error, check.context.signal);
      throw error;
    }
  }

  setEventSink(sink: PermissionEventSink | undefined): void {
    this.approvals.setEventSink(sink);
  }

  resolve(
    requestId: string,
    decision: ApprovalDecision,
    options?: ApprovalResolveOptions | ApprovalDenialOptions,
  ): Promise<boolean> {
    return this.approvals.resolve(requestId, decision, options);
  }

  createRule(check: PermissionCheck, options: CreatePermissionRuleOptions): Promise<PersistentPermissionRule> {
    return this.rules.createRule(check, options);
  }

  listRules(scopeId?: string): Promise<readonly PersistentPermissionRule[]> {
    return this.rules.listRules(scopeId);
  }

  createRuleFrom(sourceId: string, options: CreatePermissionRuleOptions): Promise<PersistentPermissionRule> {
    return this.rules.createRuleFrom(sourceId, options);
  }

  revokeRule(ruleId: string): Promise<boolean> {
    return this.rules.revokeRule(ruleId);
  }

  revokeSessionGrant(grantKey: string): boolean {
    return this.sessionGrants.delete(grantKey);
  }

  close(reason?: string): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;

    this.sessionGrants.clear();
    return this.approvals.close(reason);
  }

  private async recheckApproval(
    check: PermissionCheck,
    approved: NormalizedDecision,
    definitionKey: string,
    approval: ApprovalResolution,
  ): Promise<void> {
    const current = normalizeDecision(await this.policy(check));
    this.checkExecution(check);
    const rules = await this.rules.matchingRules(check, current, definitionKey);
    this.checkExecution(check);
    await this.rules.rejectDenied(check, current, rules);
    if (current.decision === "ask" && !sameScope(approved, current)) {
      throw new PermissionDeniedError(check.tool.name);
    }
    if (approval.decision === "allow-session" && (current.requireApproval || !sameScope(approved, current))) {
      throw new PermissionDeniedError(check.tool.name);
    }
    if (approval.decision === "allow-persistent") {
      const rule = rules.find((candidate) => candidate.id === approval.ruleId && candidate.decision === "allow");
      if (current.requireApproval || rule === undefined) throw new PermissionDeniedError(check.tool.name);
      await this.rules.useRule(rule, check);
      await this.rules.recheckRule(check, current, definitionKey, rule.id);
    }
  }

  private checkExecution(check: PermissionCheck): void {
    this.throwIfClosed();
    throwIfAborted(check.context.signal);
  }

  private throwIfClosed(): void {
    if (this.closed) throw new PermissionExecutorClosedError();
  }
}

function fatalPermissionError(toolName: string, error: unknown): Error {
  return new FatalToolExecutionError(
    `Permission evaluation failed for tool "${toolName}": ${errorMessage(error)}`,
    error instanceof Error ? { cause: error } : undefined,
  );
}

function sessionDefinitionKey(outcome: NormalizedDecision, definitionKey: string): string {
  return JSON.stringify([outcome.persistent?.scopeId ?? null, definitionKey]);
}

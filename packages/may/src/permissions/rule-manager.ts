import { omitUndefined } from "../core/index.js";
import {
  immutableCheck,
  normalizeDecision,
  permissionDefinitionKey,
  sameScope,
  type NormalizedDecision,
} from "./decision.js";
import { PermissionDeniedError } from "./errors.js";
import type { PermissionRuleStore, PersistentPermissionRule } from "./rules.js";
import type {
  ApprovalDenialOptions,
  ApprovalResolveOptions,
  CreatePermissionRuleOptions,
  PermissionCheck,
  PermissionEventPayload,
  PermissionPolicy,
} from "./types.js";

export class PermissionRuleManager {
  constructor(
    private readonly ruleStore: PermissionRuleStore | undefined,
    private readonly policy: PermissionPolicy,
    private readonly evaluatePolicy: (check: PermissionCheck) => Promise<NormalizedDecision>,
    private readonly throwIfClosed: () => void,
    private readonly checkExecution: (check: PermissionCheck) => void,
    private readonly emit: (payload: PermissionEventPayload) => Promise<void>,
  ) {}

  get enabled(): boolean {
    return this.ruleStore !== undefined;
  }

  async createRule(check: PermissionCheck, options: CreatePermissionRuleOptions): Promise<PersistentPermissionRule> {
    this.checkExecution(check);
    validateRuleOptions(options);
    if (options.decision !== "allow" && options.decision !== "deny") {
      throw new TypeError("Invalid persistent rule decision");
    }
    options = Object.freeze(
      omitUndefined({
        decision: options.decision,
        createdBy: options.createdBy,
        expiresAt: options.expiresAt,
      }),
    );
    const store = this.requireRuleStore();
    const immutable = immutableCheck(check);
    const outcome = await this.evaluatePolicy(immutable);
    this.checkExecution(immutable);
    if (outcome.persistent === undefined || outcome.grantKey === undefined) {
      throw new TypeError("Permission policy does not define a persistent scope");
    }
    if (options.decision === "allow" && (outcome.decision === "deny" || outcome.requireApproval)) {
      throw new TypeError("Permission policy does not allow a persistent grant for this operation");
    }
    const rule = makeRule(immutable, outcome, permissionDefinitionKey(immutable.tool), options);
    await store.create(rule);
    this.checkExecution(immutable);
    await this.emit({ type: "rule.created", rule });
    this.checkExecution(immutable);
    return rule;
  }

  async listRules(scopeId?: string): Promise<readonly PersistentPermissionRule[]> {
    this.throwIfClosed();
    return this.requireRuleStore().list(scopeId);
  }

  async createRuleFrom(sourceId: string, options: CreatePermissionRuleOptions): Promise<PersistentPermissionRule> {
    this.throwIfClosed();
    validateRuleOptions(options);
    if (options.decision !== "allow" && options.decision !== "deny") {
      throw new TypeError("Invalid persistent rule decision");
    }
    options = Object.freeze(
      omitUndefined({
        decision: options.decision,
        createdBy: options.createdBy,
        expiresAt: options.expiresAt,
      }),
    );
    const store = this.requireRuleStore();
    const source = (await store.list()).find((rule) => rule.id === sourceId);
    this.throwIfClosed();
    if (source === undefined) throw new TypeError(`Persistent permission rule does not exist: ${sourceId}`);
    validateRuleOptions(options);
    const rule = Object.freeze(
      omitUndefined({
        id: `permission_rule_${crypto.randomUUID()}`,
        scopeId: source.scopeId,
        toolName: source.toolName,
        definitionKey: source.definitionKey,
        grantKey: source.grantKey,
        description: source.description,
        decision: options.decision,
        createdAt: Date.now(),
        createdBy: options.createdBy,
        expiresAt: options.expiresAt,
      }),
    );
    await store.create(rule);
    this.throwIfClosed();
    await this.emit({ type: "rule.created", rule });
    this.throwIfClosed();
    return rule;
  }

  async revokeRule(ruleId: string): Promise<boolean> {
    this.throwIfClosed();
    const store = this.requireRuleStore();
    const rule = (await store.list()).find((candidate) => candidate.id === ruleId);
    this.throwIfClosed();
    if (rule === undefined || !(await store.revoke(ruleId))) return false;
    await this.emit({ type: "rule.revoked", ruleId, scopeId: rule.scopeId });
    return true;
  }

  async matchingRules(
    check: PermissionCheck,
    outcome: NormalizedDecision,
    definitionKey: string,
  ): Promise<readonly PersistentPermissionRule[]> {
    const scopeId = outcome.persistent?.scopeId;
    if (this.ruleStore === undefined || scopeId === undefined) return [];
    const rules = await this.ruleStore.list(scopeId);
    const now = Date.now();
    return rules.filter(
      (rule) =>
        rule.scopeId === scopeId &&
        rule.toolName === check.tool.name &&
        rule.definitionKey === definitionKey &&
        rule.grantKey === outcome.grantKey &&
        (rule.expiresAt === undefined || rule.expiresAt > now),
    );
  }

  async rejectDenied(
    check: PermissionCheck,
    outcome: NormalizedDecision,
    rules: readonly PersistentPermissionRule[],
  ): Promise<void> {
    if (outcome.decision === "deny") throw new PermissionDeniedError(check.tool.name);
    const denied = rules.find((rule) => rule.decision === "deny");
    if (denied !== undefined) {
      await this.useRule(denied, check);
      throw new PermissionDeniedError(check.tool.name);
    }
  }

  async useRule(rule: PersistentPermissionRule, check: PermissionCheck): Promise<void> {
    await this.emit({
      type: "rule.used",
      ruleId: rule.id,
      scopeId: rule.scopeId,
      decision: rule.decision,
      runId: check.context.runId,
      toolCallId: check.context.toolCallId,
    });
    this.checkExecution(check);
  }

  async recheckRule(
    check: PermissionCheck,
    approved: NormalizedDecision,
    definitionKey: string,
    ruleId: string,
  ): Promise<void> {
    const current = normalizeDecision(await this.policy(check));
    this.checkExecution(check);
    const rules = await this.matchingRules(check, current, definitionKey);
    this.checkExecution(check);
    await this.rejectDenied(check, current, rules);
    if (
      current.requireApproval ||
      !sameScope(approved, current) ||
      !rules.some((rule) => rule.id === ruleId && rule.decision === "allow")
    ) {
      throw new PermissionDeniedError(check.tool.name);
    }
  }

  async persistApproval(
    check: PermissionCheck,
    outcome: NormalizedDecision,
    definitionKey: string,
    options: ApprovalResolveOptions,
  ): Promise<string> {
    const rule = makeRule(check, outcome, definitionKey, { ...options, decision: "allow" });
    await this.requireRuleStore().create(rule);
    this.checkExecution(check);
    await this.emit({ type: "rule.created", rule });
    this.checkExecution(check);
    return rule.id;
  }

  private requireRuleStore(): PermissionRuleStore {
    if (this.ruleStore === undefined) throw new TypeError("Persistent permission rule store is not configured");
    return this.ruleStore;
  }
}

export function validateRuleOptions(
  options: ApprovalResolveOptions | ApprovalDenialOptions | undefined,
): asserts options is ApprovalResolveOptions {
  if (
    options === undefined ||
    !("createdBy" in options) ||
    typeof options.createdBy !== "string" ||
    options.createdBy.trim() === ""
  ) {
    throw new TypeError("Persistent permission rules require a trusted createdBy identity");
  }
  if (
    options.expiresAt !== undefined &&
    (!Number.isSafeInteger(options.expiresAt) || options.expiresAt <= Date.now())
  ) {
    throw new TypeError("Persistent permission rule expiry must be a future timestamp");
  }
}

function makeRule(
  check: PermissionCheck,
  outcome: NormalizedDecision,
  definitionKey: string,
  options: CreatePermissionRuleOptions,
): PersistentPermissionRule {
  const { persistent, grantKey } = outcome;
  if (persistent === undefined || grantKey === undefined) {
    throw new TypeError("Permission policy does not define a persistent scope");
  }
  return Object.freeze(
    omitUndefined({
      id: `permission_rule_${crypto.randomUUID()}`,
      scopeId: persistent.scopeId,
      toolName: check.tool.name,
      definitionKey,
      grantKey,
      description: persistent.description,
      decision: options.decision,
      createdAt: Date.now(),
      createdBy: options.createdBy,
      expiresAt: options.expiresAt,
    }),
  );
}

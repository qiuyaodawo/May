import * as inputs from "./gateway/input.js";
import * as tasks from "./gateway/tasks.js";
import * as management from "./gateway/management.js";
import * as permissions from "./gateway/permissions.js";
import { GatewayServices } from "./gateway/services.js";
import type { ChannelInput } from "./channel-store.js";
import type { CoordinationSnapshot } from "@sortedyuan/coordination";
import type { ApprovalDecision, PersistentPermissionRule } from "@sortedyuan/may/permissions";
import { GatewayStore } from "./gateway-store.js";
import {
  GatewayRepository,
  type GatewayChannelRepository,
  type GatewayEventRecord,
  type PendingInput,
} from "./gateway-repository.js";
import { GatewayAccess } from "./gateway/access.js";
import {
  actorKey,
  type ApprovalReconcileStatus,
  entryKey,
  type GatewayActor,
  type GatewayAgentAdapter,
  type GatewayApproval,
  type GatewayBinding,
  type GatewayDelivery,
  type GatewayEntry,
  type GatewayInput,
  type GatewayMessage,
  type GatewayReceipt,
  type GatewaySession,
  type GatewaySettings,
  type GatewayStatus,
  type GatewayTask,
} from "./gateway-types.js";

export type { GatewayInput, GatewayReceipt } from "./gateway-types.js";
const terminal = (status: string) => ["completed", "failed", "cancelled"].includes(status);

export class AgentGateway {
  private readonly store: GatewayStore;
  private readonly repository: GatewayRepository;
  private readonly access: GatewayAccess;
  readonly channels: GatewayChannelRepository;
  readonly options: { directory: string; configPath: string; settings: GatewaySettings };
  private readonly services: GatewayServices;
  private readonly listeners = new Set<() => void>();
  private readonly reconfiguring = new Set<string>();
  private closing = false;
  private closePromise: Promise<void> | undefined;
  constructor(options: { directory: string; configPath: string; settings: GatewaySettings; store?: GatewayStore }) {
    this.options = { directory: options.directory, configPath: options.configPath, settings: options.settings };
    this.store = options.store ?? GatewayStore.open(options.directory);
    this.repository = new GatewayRepository(this.store);
    this.access = new GatewayAccess(this.store, this.options.settings, this.reconfiguring);
    this.channels = this.repository;
    const gateway = this;
    this.services = new GatewayServices({
      store: this.store,
      repository: this.repository,
      access: this.access,
      options: this.options,
      reconfiguring: this.reconfiguring,
      get closing() {
        return gateway.closing;
      },
      observe: (listener) => this.observe(listener),
      changed: () => this.changed(),
      status: () => this.status(),
      messages: (id, actor) => this.messages(id, actor),
      createSession: (...args) => this.createSession(...args),
    });
  }
  observe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  tasks(actor: GatewayActor, sessionId?: string): GatewayTask[] {
    return this.visibleRecords("tasks", actor, sessionId);
  }
  task(id: string, actor: GatewayActor): GatewayTask | undefined {
    const task = this.store.get<GatewayTask>("tasks", id);
    if (task) this.session(task.sessionId, actor);
    return task;
  }
  approvals(actor: GatewayActor, sessionId?: string): GatewayApproval[] {
    return this.visibleRecords("approvals", actor, sessionId);
  }
  bindings(actor: GatewayActor, sessionId?: string): GatewayBinding[] {
    return this.visibleRecords("bindings", actor, sessionId);
  }
  deliveries(actor: GatewayActor, sessionId?: string): GatewayDelivery[] {
    return this.visibleRecords("deliveries", actor, sessionId);
  }
  delivery(id: string, actor: GatewayActor) {
    this.requireOperator(actor);
    return this.repository.delivery(id) ?? this.repository.reply(id);
  }
  events(sessionId: string, actor: GatewayActor): GatewayEventRecord[] {
    return this.visibleRecords("events", actor, sessionId);
  }
  coordinationSnapshots(actor: GatewayActor): CoordinationSnapshot[] {
    this.requireOperator(actor);
    return this.store.list("coordination");
  }
  entryDefaults(actor: GatewayActor): { sessionId: string }[] {
    this.requireOperator(actor);
    return this.store.list("defaults");
  }
  configuration(actor: GatewayActor): GatewaySettings {
    this.requireOperator(actor);
    return structuredClone(this.options.settings);
  }
  private requireOperator(actor: GatewayActor): void {
    this.access.requireOperator(actor);
  }
  private visibleRecords<T extends { sessionId: string }>(
    collection: string,
    actor: GatewayActor,
    sessionId?: string,
  ): T[] {
    return this.access.visibleRecords(collection, actor, sessionId);
  }
  async listPermissionRules(actor: GatewayActor): Promise<readonly PersistentPermissionRule[]> {
    return permissions.listPermissionRules.call(this.services.permissions, actor);
  }
  async revokePermissionRule(id: string, actor: GatewayActor): Promise<boolean> {
    return permissions.revokePermissionRule.call(this.services.permissions, id, actor);
  }
  async createPermissionRule(
    sourceId: string,
    decision: "allow" | "deny",
    actor: GatewayActor,
  ): Promise<PersistentPermissionRule> {
    return permissions.createPermissionRule.call(this.services.permissions, sourceId, decision, actor);
  }
  changed(): void {
    for (const listener of this.listeners) listener();
  }
  status(): GatewayStatus {
    const { error } = this.services.coordination;
    const { adapterClosings, adapterStates } = this.services.adapters;
    return {
      state: this.closing ? "stopping" : error ? "degraded" : "running",
      error,
      agents: this.options.settings.agents.map((agent) => ({
        id: agent.id,
        name: agent.name ?? agent.id,
        enabled: agent.enabled !== false,
        status: this.reconfiguring.has(agent.id)
          ? "reconfiguring"
          : agent.enabled === false
            ? "disabled"
            : adapterClosings.has(agent.id)
              ? "releasing"
              : (adapterStates.get(agent.id) ?? "unloaded"),
      })),
      active: this.store.list<GatewayTask>("tasks").filter((task) => !terminal(task.status)).length,
    };
  }
  async adapter(id: string): Promise<GatewayAgentAdapter> {
    if (this.closing) throw new Error("Gateway is closing");
    await this.services.adapters.adapterClosings.get(id);
    if (this.closing) throw new Error("Gateway is closing");
    return this.services.adapters.resolve(id);
  }
  canAccess(session: GatewaySession, actor: GatewayActor): boolean {
    return this.access.canAccess(session, actor);
  }
  async setMemberAccess(entry: GatewayEntry, userId: string, active: boolean, occurredAt = Date.now()): Promise<void> {
    return management.setMemberAccess.call(this.services.management, entry, userId, active, occurredAt);
  }
  isAdmin(session: GatewaySession, actor: GatewayActor): boolean {
    return this.access.isAdmin(session, actor);
  }
  sessions(actor: GatewayActor): GatewaySession[] {
    return this.access.sessions(actor);
  }
  session(id: string, actor: GatewayActor): GatewaySession {
    return this.access.session(id, actor);
  }
  messages(id: string, actor: GatewayActor): GatewayMessage[] {
    this.session(id, actor);
    return this.store
      .list<GatewayMessage>("messages")
      .filter((message) => message.sessionId === id)
      .sort((a, b) => a.seq - b.seq);
  }
  resolveTargets(
    text: string,
    actor: GatewayActor,
    input: GatewayInput,
  ): { session: GatewaySession; agents: string[] } {
    return inputs.resolveTargets.call(this.services.input, text, actor, input);
  }
  createSession(
    actor: GatewayActor,
    name: string,
    agents: string[],
    allowed: string[] = [],
    entry?: GatewayEntry,
  ): GatewaySession {
    const session = this.access.createSession(actor, name, agents, allowed, entry);
    this.changed();
    return session;
  }
  updateSession(
    id: string,
    actor: GatewayActor,
    update: {
      name?: string;
      defaultAgents?: string[];
      allowedAgents?: string[];
      entry?: GatewayEntry;
      confirmBinding?: boolean;
    },
  ): GatewaySession {
    const result = this.access.updateSession(id, actor, update);
    this.changed();
    return result;
  }
  async setSessionAdmins(id: string, actor: GatewayActor, keys: string[]): Promise<void> {
    return management.setSessionAdmins.call(this.services.management, id, actor, keys);
  }
  async updateAgent(
    id: string,
    actor: GatewayActor,
    config: import("./gateway-types.js").GatewayAgentConfig | null,
  ): Promise<void> {
    return management.updateAgent.call(this.services.management, id, actor, config);
  }
  private record(
    session: GatewaySession,
    data: Omit<GatewayMessage, "id" | "sessionId" | "seq" | "createdAt">,
    deliver = true,
  ): GatewayMessage {
    return this.services.record(session, data, deliver);
  }
  private coordinationStore() {
    return this.services.coordination.store();
  }
  private coordinationAgents(session: GatewaySession, actor: GatewayActor, graphId: string) {
    return this.services.coordination.agents(session, actor, graphId);
  }
  private policy(session: GatewaySession, actor: GatewayActor) {
    return this.services.coordination.policy(session, actor);
  }
  recordChannelChange(input: ChannelInput, originalState: PendingInput["state"], sessionId?: string): void {
    const { messageId } = input;
    if ((input.eventType !== "edit" && input.eventType !== "delete") || !messageId)
      throw new Error("平台消息变更需要有效的类型和原消息 ID。");
    this.repository.recordMessageChange(input, originalState, sessionId, (session) => {
      const actor: GatewayActor = {
        kind: "platform",
        account: input.account,
        conversation: input.conversation,
        userId: input.sender,
        ...(input.threadId ? { threadId: input.threadId } : {}),
      };
      const text =
        input.eventType === "delete"
          ? `${actorKey(actor)} 已撤回平台消息 ${input.messageId}。原执行输入继续保存在历史中。`
          : `${actorKey(actor)} 已编辑平台消息 ${input.messageId}。\n最新正文：\n${input.text}`;
      const notice = this.record(
        session,
        { kind: "notice", text, actor, sourceMessageId: messageId, sourceEntry: entryKey(input) },
        false,
      );
      return notice.id;
    });
    this.changed();
  }
  handle(text: string, actor: GatewayActor, input: GatewayInput): Promise<GatewayReceipt> {
    return inputs.handle.call(this.services.input, text, actor, input);
  }
  async recoverTask(taskId: string, actor: GatewayActor): Promise<GatewayTask> {
    return tasks.recoverTask.call(this.services.tasks, taskId, actor);
  }
  retryDelivery(id: string, actor: GatewayActor, confirmUnknown = false) {
    return tasks.retryDelivery.call(this.services.tasks, id, actor, confirmUnknown);
  }
  async dispatchTask(taskId: string, actor: GatewayActor): Promise<GatewayTask> {
    return tasks.dispatchTask.call(this.services.tasks, taskId, actor);
  }
  async restore(): Promise<void> {
    return tasks.restore.call(this.services.tasks);
  }
  async resolveApproval(id: string, actor: GatewayActor, decision: ApprovalDecision): Promise<void> {
    return this.services.approvals.resolve(id, actor, decision);
  }
  reconcileApproval(id: string, actor: GatewayActor, status: ApprovalReconcileStatus): GatewayApproval {
    return this.services.approvals.reconcile(id, actor, status);
  }
  async stop(session: GatewaySession, actor: GatewayActor, agentId?: string, taskId?: string): Promise<void> {
    return this.services.stop(session, actor, agentId, taskId);
  }
  async manageSession(session: GatewaySession, actor: GatewayActor, action: string, confirmed = false): Promise<void> {
    return management.manageSession.call(this.services.management, session, actor, action, confirmed);
  }
  async maintain(): Promise<void> {
    return this.services.maintenance.run();
  }
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.closePromise = this.services.close();
    this.changed();
    return this.closePromise;
  }
}

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { coordinationService } from "@sortedyuan/coordination/plugin";
import { PluginHost } from "@sortedyuan/may/plugin";
import { FilePermissionRuleStore } from "@sortedyuan/may/permissions/file-store";
import { createGatewayAgentPlugins } from "../plugins/agents.js";
import type { GatewayRepository } from "../gateway-repository.js";
import type { GatewayStore } from "../gateway-store.js";
import {
  actorKey,
  type GatewayActor,
  type GatewayBinding,
  type GatewayMessage,
  type GatewayOperations,
  type GatewaySession,
  type GatewaySettings,
  type GatewayTask,
} from "../gateway-types.js";
import type { GatewayAccess } from "./access.js";
import { GatewayAdapterPool } from "./adapters.js";
import { GatewayApprovalService } from "./approvals.js";
import { GatewayCoordinationManager } from "./coordination-manager.js";
import * as input from "./input.js";
import { GatewayMaintenance } from "./maintenance.js";
import { CancellationUnsupportedError, manageSession, type GatewayManagementOwner } from "./management.js";
import { recordGatewayMessage } from "./messages.js";
import type { GatewayPermissionOwner } from "./permissions.js";
import { finishTask, type GatewayTaskOwner } from "./tasks.js";
import { projectTask } from "./task-projection.js";

interface GatewayServiceHost extends Pick<
  GatewayOperations,
  "observe" | "changed" | "status" | "messages" | "createSession"
> {
  readonly store: GatewayStore;
  readonly repository: GatewayRepository;
  readonly access: GatewayAccess;
  readonly options: { directory: string; configPath: string; settings: GatewaySettings };
  readonly reconfiguring: Set<string>;
  readonly closing: boolean;
}

function terminal(status: string): boolean {
  return ["completed", "failed", "cancelled"].includes(status);
}

export class GatewayServices {
  readonly adapters: GatewayAdapterPool;
  readonly approvals: GatewayApprovalService;
  readonly coordination: GatewayCoordinationManager;
  readonly maintenance: GatewayMaintenance;
  readonly input: input.GatewayInputOwner;
  readonly tasks: GatewayTaskOwner;
  readonly management: GatewayManagementOwner;
  readonly permissions: GatewayPermissionOwner;
  private plugins: Promise<PluginHost> | undefined;
  private permissionStore: Promise<FilePermissionRuleStore> | undefined;

  constructor(private readonly host: GatewayServiceHost) {
    const { store, repository, options, access, reconfiguring, changed } = host;
    const pluginHost = () => this.pluginHost();
    this.adapters = new GatewayAdapterPool(store, options, pluginHost, changed);
    const session = (...args: Parameters<GatewayAccess["session"]>) => access.session(...args);
    const canAccess = (...args: Parameters<GatewayAccess["canAccess"]>) => access.canAccess(...args);
    const requireAdmin = (...args: Parameters<GatewayAccess["requireAdmin"]>) => access.requireAdmin(...args);
    const authorizeAgent = (...args: Parameters<GatewayAccess["authorizeAgent"]>) => access.authorizeAgent(...args);
    const resolveAdapter = (id: string) => this.adapters.resolve(id);
    const binding = (session: GatewaySession, agentId: string) => this.adapters.binding(session, agentId);
    const record = (...args: Parameters<GatewayServices["record"]>) => this.record(...args);

    this.permissions = { store, options, changed, ruleStore: () => this.ruleStore() };
    this.approvals = new GatewayApprovalService({
      store,
      options,
      get closing() {
        return host.closing;
      },
      observe: host.observe,
      session,
      canAccess,
      changed,
      requireOperator: (actor) => access.requireOperator(actor),
      requireAdmin,
      authorizeAgent,
      binding,
      resolveAdapter,
      record,
    });
    const requestApproval = (...args: Parameters<GatewayApprovalService["request"]>) => this.approvals.request(...args);
    this.coordination = new GatewayCoordinationManager({
      store,
      options,
      reconfiguring,
      approvalWaiters: this.approvals.approvalWaiters,
      session,
      canAccess,
      changed,
      authorizeAgent,
      requestApproval,
      cancelApprovals: (taskId) => this.approvals.cancelTask(taskId),
      binding,
      resolveAdapter,
      record,
      pluginHost,
      onEvent: (session, task, event) => this.approvals.onEvent(session, task, event),
      projectTask: (graph, source) => projectTask(store, graph, source),
      completeTask: (task, result) => finishTask.call(this.tasks, task, result),
    });
    const coordination = {
      coordinationStore: () => this.coordination.store(),
      coordinationAgents: (...args: Parameters<GatewayCoordinationManager["agents"]>) =>
        this.coordination.agents(...args),
      policy: (...args: Parameters<GatewayCoordinationManager["policy"]>) => this.coordination.policy(...args),
      launch: (...args: Parameters<GatewayCoordinationManager["launch"]>) => this.coordination.launch(...args),
    };
    const inputAdmissions = new Map<string, Promise<void>>();
    const { adapters, adapterStates, adapterClosings, adapterUsedAt, bindingJobs } = this.adapters;
    const { graphs, jobs, taskJobs, dialogueJobs } = this.coordination;
    const stop = (...args: Parameters<GatewayServices["stop"]>) => this.stop(...args);

    this.input = {
      store,
      repository,
      options,
      inputAdmissions,
      admission: new Map(),
      get closing() {
        return host.closing;
      },
      sessions: (actor) => access.sessions(actor),
      session,
      createSession: host.createSession,
      manageSession: (...args) => manageSession.call(this.management, ...args),
      changed,
      status: host.status,
      messages: host.messages,
      resolveApproval: (...args) => this.approvals.resolve(...args),
      reconcileApproval: (...args) => this.approvals.reconcile(...args),
      isAdmin: (session, actor) => access.isAdmin(session, actor),
      stop,
      requireAdmin,
      authorizeAgent,
      requestApproval,
      binding,
      resolveAdapter,
      record,
      pluginHost,
      ...coordination,
    };
    this.tasks = {
      store,
      repository,
      options,
      graphs,
      session,
      canAccess,
      changed,
      requireAdmin,
      resolveAdapter,
      record,
      pluginHost,
      ...coordination,
    };
    this.management = {
      store,
      repository,
      options,
      reconfiguring,
      configurationJobs: new Set(),
      configurationWrite: Promise.resolve(),
      adapters,
      adapterStates,
      inputAdmissions,
      bindingJobs,
      jobs,
      taskJobs,
      approvalWaiters: this.approvals.approvalWaiters,
      get closing() {
        return host.closing;
      },
      stop,
      session,
      changed,
      record,
      requireAdmin,
      resolveAdapter,
      waitForAgentApprovals: (id) => this.approvals.waitForAgent(id),
      closeAdapter: (...args) => this.adapters.close(...args),
    };
    this.maintenance = new GatewayMaintenance({
      store,
      options,
      adapters,
      adapterClosings,
      adapterUsedAt,
      reconfiguring,
      inputAdmissions,
      dialogueJobs,
      bindingJobs,
      approvalWaiters: this.approvals.approvalWaiters,
      get closing() {
        return host.closing;
      },
      handle: (...args) => input.handle.call(this.input, ...args),
      session,
      canAccess,
      changed,
      resolveAdapter,
      record,
      closeAdapter: (...args) => this.adapters.close(...args),
    });

    repository.recoverDeliveries();
    this.approvals.recover();
  }

  record(
    session: GatewaySession,
    data: Omit<GatewayMessage, "id" | "sessionId" | "seq" | "createdAt">,
    deliver = true,
  ): GatewayMessage {
    const { store, repository, changed } = this.host;
    return recordGatewayMessage(store, repository, session, data, deliver, changed);
  }

  async stop(session: GatewaySession, actor: GatewayActor, agentId?: string, taskId?: string): Promise<void> {
    const { store, access, options, observe } = this.host;
    const { activeBindings, graphs, taskJobs } = this.coordination;
    const tasks = store
      .list<GatewayTask>("tasks")
      .filter(
        (task) =>
          task.sessionId === session.id &&
          !terminal(task.status) &&
          (!agentId || task.agentId === agentId) &&
          (!taskId || task.id === taskId),
      );
    if (!taskId && !agentId && !access.isAdmin(session, actor) && tasks.length > 1)
      throw new Error("请使用 /stop --task <ID> 指定任务。");
    for (const task of tasks) {
      if (!access.isAdmin(session, actor) && actorKey(actor) !== actorKey(task.actor))
        throw new Error("无权停止其他成员的工作。");
      if (
        activeBindings.get(`${session.id}:${task.agentId}`) === task.id &&
        !(await this.adapters.resolve(task.agentId)).capabilities.cancel
      )
        throw new CancellationUnsupportedError(`Agent ${task.agentId} 不支持取消，请等待当前执行结束。`);
      const runtime = graphs.get(task.graphId);
      if (runtime) await runtime.cancel(randomUUID(), task.graphTaskId);
      const binding = store.get<GatewayBinding>("bindings", `${session.id}:${task.agentId}`);
      if (binding?.conversationId && activeBindings.get(binding.id) === task.id)
        await (await this.adapters.resolve(task.agentId)).cancel?.(binding.conversationId);
      await taskJobs.get(task.id);
      if (runtime)
        await new Promise<void>((resolve) => {
          let unsubscribe = () => {};
          const finish = () => {
            clearTimeout(timer);
            unsubscribe();
            resolve();
          };
          const check = () => {
            const current = store.get<GatewayTask>("tasks", task.id);
            if (!current || terminal(current.status) || current.status === "recovery-required") finish();
          };
          const timer = setTimeout(finish, options.settings.shutdownMs);
          unsubscribe = observe(check);
          check();
        });
    }
  }

  async close(): Promise<void> {
    const { store, options, changed } = this.host;
    const { graphs, jobs, relays } = this.coordination;
    const { adapterClosings, adapters, bindingJobs } = this.adapters;
    const { configurationJobs } = this.management;
    const errors: unknown[] = [];
    const settle = async (operations: readonly Promise<unknown>[]) => {
      for (const result of await Promise.allSettled(operations))
        if (result.status === "rejected") errors.push(result.reason);
    };
    const admission = () => Promise.allSettled([...this.input.admission.values()].map((item) => item.job));
    const wait = (async () => {
      await admission();
      await settle([...jobs.values()]);
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        wait,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, options.settings.shutdownMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    const releaseGraphs = () =>
      settle(
        [...graphs.values()].map(async (runtime) =>
          (await this.pluginHost()).get(coordinationService).release(runtime),
        ),
      );
    await releaseGraphs();
    await admission();
    await releaseGraphs();
    await settle([...jobs.values()]);
    await settle([...relays.values()]);
    await Promise.allSettled([...bindingJobs.values()]);
    try {
      this.approvals.cancelPending();
      changed();
    } catch (error) {
      errors.push(error);
    }
    await settle([...configurationJobs, ...this.maintenance.jobs]);
    await settle([this.management.configurationWrite]);
    await settle([...adapterClosings.values()]);
    await settle([...adapters].map(([id, adapter]) => this.adapters.close(id, adapter)));
    if (this.plugins) await settle([this.plugins.then((host) => host.close())]);
    if (this.permissionStore && errors.length === 0)
      await settle([this.permissionStore.then((store) => store.close())]);
    try {
      store.close();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length) throw new AggregateError([...new Set(errors)], "Gateway cleanup failed");
  }

  private pluginHost(): Promise<PluginHost> {
    return (this.plugins ??= PluginHost.create({
      plugins: createGatewayAgentPlugins({ ...this.host.options, permissionRuleStore: () => this.ruleStore() }),
    }));
  }

  private ruleStore(): Promise<FilePermissionRuleStore> {
    if (this.host.closing) return Promise.reject(new Error("Gateway 正在关闭。"));
    if (!this.host.options.settings.persistentRules) return Promise.reject(new Error("持久权限规则尚未启用。"));
    return (this.permissionStore ??= FilePermissionRuleStore.open({
      path: join(this.host.options.directory, "permission-rules.json"),
    }));
  }
}

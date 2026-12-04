import { randomUUID } from "node:crypto";
import { readEmbeddedImage } from "@sortedyuan/media";
import type { AgentApplicationEvent, AgentWorkspaceController } from "@sortedyuan/may";
import { AsyncStateSerializer, type ContentPart, type UserMessage } from "@sortedyuan/may/core";
import type { SessionEvent } from "@sortedyuan/may/session";
import type { ApplicationUiOptions } from "./application-options.js";
import {
  composeSessionSnapshot,
  linkForkPoints,
  orderSessions,
  permissionRuleOutput,
  projectSession,
  sessionResources,
  sessionResourcesVersion,
  snapshotInteractions,
  snapshotPanels,
} from "./application-presentation.js";
import {
  commandArgs,
  UiError,
  type UiCommand,
  type UiHost,
  type UiReceipt,
  type UiSnapshot,
  type UiPageRequest,
  type UiFieldRequest,
} from "./protocol.js";
import { UiProjection } from "./projection.js";
import { readPage, historyPage, recordedField, fieldPage, searchHistory } from "./reading.js";
import { registerHostStatusReader } from "./status.js";

export type { ApplicationUiOptions } from "./application-options.js";

type UiApplication = Omit<AgentWorkspaceController<{ type: string }>, "compactContext" | "forkSession"> & {
  compactContext(): Promise<unknown>;
};

/**
 * Adapter for a single-active-session workspace, shared by all connected operators.
 * @experimental
 */
export class ApplicationUiHost implements UiHost {
  readonly hostId = randomUUID();
  private revision = 0;
  private projection = new UiProjection();
  private readonly durableProjections = new Map<
    string,
    { readonly lastSeq: number; readonly projection: UiProjection }
  >();
  private listeners = new Set<() => void>();
  private iterator: AsyncIterator<{ type: string }>;
  private relay: Promise<void>;
  private readonly mutations = new AsyncStateSerializer();
  private readonly pendingCommands = new Set<Promise<UiReceipt>>();
  private closed = false;
  private closing: Promise<void> | undefined;
  private fault: string | undefined;
  constructor(
    private readonly app: UiApplication,
    private readonly options: ApplicationUiOptions,
  ) {
    this.iterator = (options.events ?? app.events)[Symbol.asyncIterator]();
    this.relay = this.consume().catch(() => {
      this.fault = "运行事件连接已停止。请检查宿主后重新启动。";
      this.changed();
    });
    registerHostStatusReader(this, () => {
      const running = this.app.isRunning;
      const busy = running || Boolean(this.options.controls?.().busy);
      const interactionIds = running && !this.fault ? [...this.projection.interactions.keys()] : [];
      return {
        version: 1,
        hostId: this.hostId,
        revision: this.revision,
        activeRun: busy,
        interactionIds,
      };
    });
  }
  subscribe(listener: () => void): () => void {
    this.assertOpen();
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  changed(): void {
    this.revision++;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        /* A view cannot stop the relay. */
      }
    }
  }
  private async consume(): Promise<void> {
    while (true) {
      const next = await this.iterator.next();
      if (next.done) return;
      if (next.value.type === "session.changed") this.projection = new UiProjection();
      else this.projection.event(next.value as AgentApplicationEvent);
      this.changed();
    }
  }
  snapshot(_selectedId?: string): Promise<UiSnapshot> {
    return this.queuedSnapshot();
  }
  private queuedSnapshot(selectedId?: string, all = false): Promise<UiSnapshot> {
    this.assertOpen();
    return this.mutations.idle().then(() => this.buildSnapshot(selectedId, 0, all));
  }
  private commandNames(viewingActive = true): string[] {
    if (this.closed || this.fault) return [];
    const running = this.app.isRunning,
      commands: string[] = [];
    if (!running) commands.push("session.new", "session.activate", "session.delete");
    if (viewingActive) {
      commands.push(
        ...(running
          ? ["run.cancel", ...(this.projection.interactions.size ? ["approval.resolve"] : [])]
          : ["message.submit", "session.rename", "context.compact", ...(this.options.commands ?? [])]),
      );
      commands.push(...(this.options.concurrentCommands ?? []));
      if (this.options.permissionRules !== undefined) commands.push("permission.rules.list", "permission.rules.revoke");
      if (this.options.permissionRules?.create !== undefined) commands.push("permission.rules.create");
    }
    const available = this.options.available?.bind(this.options);
    return available === undefined ? commands : commands.filter(available);
  }
  private assertOpen(): void {
    if (this.closed) throw new UiError(503, "宿主正在关闭。");
  }
  private durableProjection(sessionId: string, events: readonly SessionEvent[]): UiProjection {
    const lastSeq = events.at(-1)?.seq ?? 0;
    const cached = this.durableProjections.get(sessionId);
    if (cached?.lastSeq === lastSeq) return cached.projection;
    const projection = new UiProjection(Infinity);
    projection.history(events);
    this.durableProjections.delete(sessionId);
    this.durableProjections.set(sessionId, { lastSeq, projection });
    if (this.durableProjections.size > 8) {
      const oldest = this.durableProjections.keys().next();
      if (!oldest.done) this.durableProjections.delete(oldest.value);
    }
    return projection;
  }
  private async buildSnapshot(selectedId?: string, attempt = 0, all = false): Promise<UiSnapshot> {
    this.assertOpen();
    const revision = this.revision,
      activeId = this.app.sessionId,
      running = this.app.isRunning;
    const viewingId = selectedId ?? activeId,
      viewingActive = viewingId === activeId;
    const sessions = await this.app.listSessions();
    if (!sessions.some((session) => session.id === viewingId)) throw new UiError(404, "会话不存在或不属于当前工作区。");
    const readHistory = this.app.readSessionHistory?.bind(this.app);
    if (!viewingActive && readHistory === undefined) throw new UiError(409, "当前宿主不支持只读历史浏览。");
    const [history, panels, choices, workspace, rawForkPoints, checkpoints, worktrees, contextUsage] =
      await Promise.all([
        viewingActive ? this.app.history() : readHistory?.(viewingId),
        viewingActive ? this.options.panels?.() : undefined,
        viewingActive ? this.options.choices?.() : undefined,
        this.options.workspace?.(),
        this.options.forkPoints?.(viewingId),
        this.options.checkpoints?.(viewingId),
        this.options.worktrees?.(),
        viewingActive ? this.options.contextUsage?.() : undefined,
      ]);
    const visibleSessions = sessions.filter(
      (session, index) => index < 500 || session.id === viewingId || session.id === activeId,
    );
    if (history === undefined) throw new UiError(409, "当前宿主不支持只读历史浏览。");
    const resources = sessionResources(visibleSessions, activeId, running);
    const resourcesVersion = sessionResourcesVersion(sessions);
    const projected = projectSession(
      this.durableProjection(viewingId, history),
      viewingActive ? this.projection : undefined,
      !viewingActive || !running || this.fault !== undefined,
    );
    const interactions = snapshotInteractions(
      viewingActive && running && !this.fault ? this.projection : undefined,
      this.options.permissionActor !== undefined,
    );
    const commands = this.commandNames(viewingActive);
    const forkPoints = linkForkPoints(rawForkPoints, projected);
    this.assertOpen();
    if (activeId !== this.app.sessionId || running !== this.app.isRunning) {
      if (attempt < 2) return this.buildSnapshot(selectedId, attempt + 1, all);
      throw new UiError(409, "运行会话状态已改变，请刷新后重试。");
    }
    return composeSessionSnapshot(
      { hostId: this.hostId, revision, activeId, selectedId: viewingId, product: this.options.product },
      projected,
      all,
      readHistory !== undefined,
      {
        resources,
        resourcesVersion,
        interactions,
        commands,
        panels: snapshotPanels(
          this.app.workspace,
          viewingId,
          running,
          panels,
          viewingActive && this.options.permissionRules !== undefined,
        ),
        choices: choices ?? [],
        ...(workspace ? { workspace } : {}),
        ...(forkPoints ? { forkPoints } : {}),
        ...(checkpoints ? { checkpoints } : {}),
        ...(worktrees ? { worktrees } : {}),
        ...(this.options.badges ? { badges: this.options.badges() } : {}),
        ...(contextUsage ? { contextUsage } : {}),
        ...(viewingActive && this.options.controls ? { controls: this.options.controls() } : {}),
        ...(this.fault === undefined ? {} : { notice: this.fault }),
      },
    );
  }
  async resources(request: UiPageRequest) {
    this.assertOpen();
    const sessions = orderSessions(await this.app.listSessions());
    const items = sessionResources(sessions, this.app.sessionId, this.app.isRunning);
    return readPage(this.hostId, "resources", items, request, (item, query) =>
      item.title.toLocaleLowerCase().includes(query),
    );
  }
  async media(selectedId: string, id: string) {
    this.assertOpen();
    if (!(await this.app.listSessions()).some((session) => session.id === selectedId))
      throw new UiError(404, "会话不存在或不属于当前工作区。");
    const events =
      selectedId === this.app.sessionId ? await this.app.history() : await this.app.readSessionHistory?.(selectedId);
    if (!events) throw new UiError(404, "会话历史不可用。");
    const projection = this.durableProjection(selectedId, events);
    const source = projection.mediaSources.get(id);
    if (!source) throw new UiError(404, "图片不属于此会话。");
    return (this.options.readMedia ?? readEmbeddedImage)(source);
  }
  async history(selectedId: string, request: UiPageRequest) {
    if (!this.app.readSessionHistory) throw new UiError(409, "宿主不支持只读历史。");
    return historyPage(
      this.hostId,
      selectedId,
      (await this.queuedSnapshot(selectedId, true)).blocks,
      request,
      searchHistory(await this.app.readSessionHistory(selectedId), request.query),
    );
  }
  async field(selectedId: string, request: UiFieldRequest) {
    if (!this.app.readSessionHistory) throw new UiError(409, "宿主不支持只读详情。");
    const snapshot = await this.queuedSnapshot(selectedId, true),
      block = snapshot.blocks.find((b) => b.id === request.blockId);
    if (!block) throw new UiError(404, "该记录不属于当前资源或已不可用。");
    const events = await this.app.readSessionHistory(selectedId);
    return fieldPage(this.hostId, selectedId, request, recordedField(events, block, request.field));
  }
  execute(command: UiCommand): Promise<UiReceipt> {
    if (this.closed) return Promise.reject(new UiError(503, "宿主正在关闭。"));
    const concurrent = this.options.concurrentCommands?.includes(command.name) === true;
    const work = concurrent
      ? Promise.resolve().then(() => this.apply(command))
      : this.mutations.run(() => this.apply(command));
    this.pendingCommands.add(work);
    void work.then(
      () => this.pendingCommands.delete(work),
      () => this.pendingCommands.delete(work),
    );
    return work;
  }
  async complete(selectedId: string, text: string) {
    this.assertOpen();
    if (selectedId !== this.app.sessionId || !this.options.complete) throw new UiError(409, "当前会话不支持命令补全。");
    return { hostId: this.hostId, items: await this.options.complete(text) };
  }
  private async apply(command: UiCommand): Promise<UiReceipt> {
    const transition =
      command.name === "session.activate" || command.name === "session.new" || command.name === "session.delete";
    if (!command.targetId) throw new UiError(409, "请指定会话。");
    const assertCurrent = () => {
      this.assertOpen();
      if (
        command.hostId !== this.hostId ||
        (transition ? command.expectedActiveId !== this.app.sessionId : command.targetId !== this.app.sessionId)
      )
        throw new UiError(409, "当前会话已改变，请检查当前状态后重试。");
    };
    const assertAllowed = () => {
      assertCurrent();
      if (!this.commandNames().includes(command.name)) throw new UiError(409, "当前状态不允许此操作。");
    };
    assertCurrent();
    if (this.options.interactionCommands?.includes(command.name)) {
      if (!this.options.available?.(command.name) || !this.options.execute) throw new UiError(409, "交互已不可用。");
      return this.options.execute(command);
    }
    assertAllowed();
    switch (command.name) {
      case "message.submit": {
        const attachments = command.attachments;
        if (attachments?.length) {
          commandArgs(command, [], ["text"]);
        } else {
          commandArgs(command, ["text"]);
        }
        const text = command.args.text ?? "";
        if (text.length > 16_384) throw new UiError(400, "输入不能超过 16,384 个字符。");
        const receipt = await this.options.submit?.(text, attachments);
        if (receipt) return receipt;
        assertAllowed();
        let input: string | UserMessage = text;
        if (attachments?.length) {
          const parts: ContentPart[] = [];
          if (text.trim()) parts.push({ type: "text", text });
          for (const attachment of attachments) {
            parts.push({
              type: "image",
              source: { type: "base64", mediaType: attachment.mimeType, data: attachment.data },
            });
          }
          input = { role: "user", content: parts };
        }
        const run = await this.app.submit({ input, inputId: `web:${command.requestId}` });
        run.result
          .catch(() => undefined)
          .finally(() => this.changed())
          .catch(() => undefined);
        break;
      }
      case "run.cancel":
        commandArgs(command, []);
        this.app.cancel("Cancelled by operator");
        break;
      case "approval.resolve": {
        commandArgs(command, ["id", "decision"], ["feedback"]);
        const decision = command.args.decision;
        if (
          decision !== "allow" &&
          decision !== "allow-session" &&
          decision !== "allow-persistent" &&
          decision !== "deny"
        )
          throw new UiError(400, "无效的审批决定。");
        const requestId = command.args.id ?? "";
        const request = this.projection.interactions.get(requestId);
        if (!request?.choices.some((choice) => choice.value === decision))
          throw new UiError(409, "审批已失效或该选项不可用。请刷新后检查。");
        const actor = decision === "allow-persistent" ? this.options.permissionActor?.() : undefined;
        if (decision === "allow-persistent" && !actor?.trim()) throw new UiError(409, "宿主没有提供权限管理身份。");
        const feedback = (command.feedback?.trim() || command.args.feedback?.trim() || "").trim();
        const resolveOptions =
          actor !== undefined ? { createdBy: actor } : decision === "deny" && feedback ? { feedback } : undefined;
        if (!(await this.app.resolveApproval(requestId, decision, resolveOptions)))
          throw new UiError(409, "此审批已经结束或失效。");
        if (feedback && this.options.onApprovalFeedback) {
          await this.options.onApprovalFeedback(requestId, decision, feedback);
        }
        break;
      }
      case "permission.rules.list": {
        commandArgs(command, []);
        const manager = this.requirePermissionRules();
        const rules = await manager.list();
        assertAllowed();
        return {
          selectedId: this.app.sessionId,
          output: permissionRuleOutput(rules, manager.create !== undefined),
        };
      }
      case "permission.rules.create": {
        commandArgs(command, ["sourceId", "decision"]);
        const { decision, sourceId } = command.args;
        if (decision !== "allow" && decision !== "deny") throw new UiError(400, "无效的规则决定。");
        const manager = this.requirePermissionRules();
        if (!sourceId || !(await manager.list()).some((rule) => rule.id === sourceId))
          throw new UiError(404, "规则不属于当前权限范围。");
        assertAllowed();
        if (manager.create === undefined) throw new UiError(409, "当前状态不允许此操作。");
        await manager.create(sourceId, decision);
        break;
      }
      case "permission.rules.revoke": {
        commandArgs(command, ["id"]);
        const manager = this.requirePermissionRules();
        const { id } = command.args;
        if (!id || !(await manager.list()).some((rule) => rule.id === id))
          throw new UiError(404, "规则不属于当前权限范围。");
        assertAllowed();
        if (!(await manager.revoke(id))) throw new UiError(404, "规则已经撤销。");
        break;
      }
      case "session.new":
        commandArgs(command, []);
        await this.app.newSession();
        this.projection = new UiProjection();
        break;
      case "session.activate": {
        commandArgs(command, []);
        if (!(await this.app.listSessions()).some((session) => session.id === command.targetId))
          throw new UiError(404, "会话不属于当前工作区。");
        assertAllowed();
        await this.app.resumeSession(command.targetId);
        this.projection = new UiProjection();
        break;
      }
      case "session.delete": {
        commandArgs(command, []);
        if (command.targetId === this.app.sessionId) throw new UiError(409, "无法删除当前会话，请先切换到其它会话。");
        const sessions = await this.app.listSessions();
        if (!sessions.some((session) => session.id === command.targetId))
          throw new UiError(404, "会话不属于当前工作区。");
        assertAllowed();
        if (!(await this.app.deleteSession(command.targetId))) throw new UiError(404, "会话已不存在。");
        break;
      }
      case "session.rename": {
        commandArgs(command, ["title"]);
        const { title } = command.args;
        if (title === undefined) throw new UiError(400, "命令参数不正确。");
        await this.app.renameSession(this.app.sessionId, title.slice(0, 160));
        break;
      }
      case "context.compact":
        commandArgs(command, []);
        await this.app.compactContext();
        break;
      default: {
        if (!this.options.execute) throw new UiError(400, "命令没有实现。");
        const receipt = await this.options.execute(command);
        this.changed();
        return receipt;
      }
    }
    this.changed();
    return { selectedId: this.app.sessionId };
  }
  private requirePermissionRules(): NonNullable<ApplicationUiOptions["permissionRules"]> {
    const manager = this.options.permissionRules;
    if (manager === undefined) throw new UiError(409, "当前状态不允许此操作。");
    return manager;
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    return (this.closing = this.closeOnce());
  }
  private async closeOnce(): Promise<void> {
    const [applicationClosing] = await Promise.allSettled([
      this.options.closeApplication === false ? Promise.resolve() : Promise.resolve().then(() => this.app.close()),
      ...this.pendingCommands,
    ]);
    try {
      await this.iterator.return?.();
      await this.relay;
    } finally {
      this.listeners.clear();
    }
    if (applicationClosing?.status === "rejected") throw applicationClosing.reason;
  }
}

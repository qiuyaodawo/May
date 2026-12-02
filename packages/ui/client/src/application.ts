import { createHash, randomUUID } from "node:crypto";
import { readEmbeddedImage, type MediaReader } from "@sortedyuan/media";
import type { AgentApplicationEvent, AgentWorkspaceController } from "@sortedyuan/may";
import { AsyncStateSerializer, type ContentPart, type UserMessage } from "@sortedyuan/may/core";
import type { PersistentPermissionRule } from "@sortedyuan/may/permissions";
import {
  commandArgs,
  UiError,
  type UiCommand,
  type UiHost,
  type UiImageAttachmentInput,
  type UiPanel,
  type UiProduct,
  type UiReceipt,
  type UiSnapshot,
  type UiChoice,
  type UiPageRequest,
  type UiFieldRequest,
  type UiControls,
  type UiCompletion,
} from "./protocol.js";
import { UiProjection } from "./projection.js";
import { readPage, historyPage, recordedField, fieldPage, searchHistory } from "./reading.js";
import { registerHostStatusReader } from "./status.js";

/** @experimental */
export interface ApplicationUiOptions {
  readonly workspace?: () => Promise<import("./protocol.js").UiWorkspaceGit | undefined>;
  readonly forkPoints?: (sessionId: string) => Promise<readonly import("./protocol.js").UiForkPoint[]>;
  readonly checkpoints?: (sessionId: string) => Promise<readonly import("./protocol.js").UiCheckpoint[]>;
  readonly worktrees?: () => Promise<readonly import("./protocol.js").UiWorktree[]>;
  readonly badges?: () => readonly import("./protocol.js").UiBadge[];
  readonly contextUsage?: () => Promise<import("./protocol.js").UiContextUsage | undefined>;
  readonly readMedia?: MediaReader;
  readonly events?: AsyncIterable<{ type: string }>;
  readonly closeApplication?: boolean;
  readonly product: UiProduct;
  readonly panels?: () => Promise<readonly UiPanel[]>;
  readonly choices?: () => Promise<readonly UiChoice[]>;
  readonly commands?: readonly string[];
  readonly execute?: (command: UiCommand) => Promise<UiReceipt>;
  readonly controls?: () => UiControls;
  readonly concurrentCommands?: readonly string[];
  readonly interactionCommands?: readonly string[];
  readonly available?: (name: string) => boolean;
  readonly complete?: (text: string) => Promise<readonly UiCompletion[]>;
  readonly submit?: (text: string, attachments?: readonly UiImageAttachmentInput[]) => Promise<UiReceipt | undefined>;
  readonly onApprovalFeedback?: (
    requestId: string,
    decision: "allow" | "allow-session" | "allow-persistent" | "deny",
    feedback: string,
  ) => void | Promise<void>;
  readonly permissionActor?: () => string;
  readonly permissionRules?: {
    readonly list: () => Promise<readonly PersistentPermissionRule[]>;
    readonly revoke: (id: string) => Promise<boolean>;
    readonly create?: (sourceId: string, decision: "allow" | "deny") => Promise<PersistentPermissionRule>;
  };
}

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
    return this.options.available ? commands.filter((name) => this.options.available!(name)) : commands;
  }
  private assertOpen(): void {
    if (this.closed) throw new UiError(503, "宿主正在关闭。");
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
    if (!viewingActive && !this.app.readSessionHistory) throw new UiError(409, "当前宿主不支持只读历史浏览。");
    const history = viewingActive ? await this.app.history() : await this.app.readSessionHistory!(viewingId);
    // Keep the selected/active entries available even beyond the recent-resource limit.
    const visibleSessions = sessions.filter(
      (session, index) => index < 500 || session.id === viewingId || session.id === activeId,
    );
    const resources = visibleSessions.map((s) => ({
      id: s.id,
      kind: "session" as const,
      title: s.title ?? s.preview?.slice(0, 72) ?? "新会话",
      status: s.id === activeId && running ? "running" : "idle",
      updatedAt: s.lastUsedAt,
    }));
    const resourcesVersion = createHash("sha256")
      .update(
        JSON.stringify(
          [...sessions]
            .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
            .map((s) => [s.id, s.createdAt, s.title ?? s.preview?.slice(0, 72) ?? "新会话"]),
        ),
      )
      .digest("hex");
    const projected = new UiProjection(Infinity);
    projected.history(history);
    if (viewingActive) {
      // Durable completed blocks win; only the execution owner's live deltas fill gaps.
      for (const [id, block] of this.projection.blocks)
        if (
          !projected.blocks.has(id) ||
          ["running", "streaming", "awaiting-approval"].includes(projected.blocks.get(id)?.status ?? "")
        )
          projected.blocks.set(id, block);
    }
    if (!viewingActive || !running || this.fault) projected.settle();
    const interactions =
      viewingActive && running && !this.fault
        ? [...this.projection.interactions.values()].map((interaction) => ({
            ...interaction,
            choices:
              this.options.permissionActor === undefined
                ? interaction.choices.filter((choice) => choice.value !== "allow-persistent")
                : interaction.choices,
          }))
        : [];
    const commands = this.commandNames(viewingActive);
    const panels = viewingActive ? ((await this.options.panels?.()) ?? []) : [];
    const choices = viewingActive ? ((await this.options.choices?.()) ?? []) : [];
    const workspace = await this.options.workspace?.();
    const rawForkPoints = await this.options.forkPoints?.(viewingId);
    const forkPoints = rawForkPoints?.map((point) => {
      const reply = [...projected.blocks.values()]
        .reverse()
        .find((block) => block.kind === "assistant" && block.runId === point.runId);
      return reply ? { ...point, blockId: reply.id } : point;
    });
    const checkpoints = await this.options.checkpoints?.(viewingId);
    const worktrees = await this.options.worktrees?.();
    const contextUsage = viewingActive ? await this.options.contextUsage?.() : undefined;
    this.assertOpen();
    if (activeId !== this.app.sessionId || running !== this.app.isRunning) {
      if (attempt < 2) return this.buildSnapshot(selectedId, attempt + 1, all);
      throw new UiError(409, "运行会话状态已改变，请刷新后重试。");
    }
    const page = historyPage(this.hostId, viewingId, [...projected.blocks.values()]);
    return {
      version: 1,
      hostId: this.hostId,
      revision,
      product: this.options.product,
      resources,
      resourcesVersion,
      ...(workspace ? { workspace } : {}),
      ...(forkPoints ? { forkPoints } : {}),
      ...(checkpoints ? { checkpoints } : {}),
      ...(worktrees ? { worktrees } : {}),
      ...(this.options.badges ? { badges: this.options.badges() } : {}),
      ...(contextUsage ? { contextUsage } : {}),
      selectedId: viewingId,
      activeId,
      blocks: all ? [...projected.blocks.values()] : page.items,
      historyPage: { nextCursor: page.nextCursor, total: page.total },
      reads: {
        resources: true,
        history: Boolean(this.app.readSessionHistory),
        fields: Boolean(this.app.readSessionHistory),
      },
      interactions,
      commands,
      panels: [
        {
          id: "workspace",
          title: "工作区",
          fields: [
            { label: "目录", value: this.app.workspace },
            { label: "当前会话", value: viewingId },
            { label: "执行状态", value: running ? "运行中" : "空闲" },
          ],
        },
        ...panels,
        ...(viewingActive && this.options.permissionRules !== undefined
          ? [
              {
                id: "permission-rules",
                title: "持久权限规则",
                fields: [],
                actions: [{ label: "查看和管理规则", command: "permission.rules.list", args: {} }],
              },
            ]
          : []),
      ],
      choices,
      ...(viewingActive && this.options.controls ? { controls: this.options.controls() } : {}),
      ...(this.fault === undefined ? {} : { notice: this.fault }),
    };
  }
  async resources(request: UiPageRequest) {
    this.assertOpen();
    const sessions = [...(await this.app.listSessions())].sort(
      (a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id),
    );
    const items = sessions.map((s) => ({
      id: s.id,
      kind: "session" as const,
      title: s.title ?? s.preview?.slice(0, 72) ?? "新会话",
      status: s.id === this.app.sessionId && this.app.isRunning ? "running" : "idle",
      updatedAt: s.lastUsedAt,
    }));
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
    const projection = new UiProjection(Infinity);
    projection.history(events);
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
        const rules = await this.options.permissionRules!.list();
        assertAllowed();
        return {
          selectedId: this.app.sessionId,
          output: {
            title: "持久权限规则",
            text:
              rules.length === 0
                ? "当前没有持久权限规则。"
                : rules
                    .map(
                      (rule) =>
                        `${rule.decision === "allow" ? "允许" : "禁止"} · ${rule.toolName}\n${rule.description}\n范围：${rule.scopeId}\n创建者：${rule.createdBy}\n有效期：${rule.expiresAt === undefined ? "持续有效" : new Date(rule.expiresAt).toISOString()}\n规则 ID：${rule.id}`,
                    )
                    .join("\n\n"),
            actions: rules.flatMap((rule) => [
              {
                label: `撤销 ${rule.description}`,
                command: "permission.rules.revoke",
                args: { id: rule.id },
                confirm: `确认撤销规则 ${rule.id}？后续工具调用将重新检查权限。`,
              },
              ...(this.options.permissionRules!.create === undefined
                ? []
                : (["allow", "deny"] as const).map((decision) => ({
                    label: `按此范围创建${decision === "allow" ? "允许" : "禁止"}规则`,
                    command: "permission.rules.create",
                    args: { sourceId: rule.id, decision },
                    confirm: `确认${decision === "allow" ? "持续允许" : "持续禁止"}：${rule.description}？范围：${rule.scopeId}。禁止规则优先于允许规则。`,
                  }))),
            ]),
          },
        };
      }
      case "permission.rules.create": {
        commandArgs(command, ["sourceId", "decision"]);
        const decision = command.args.decision;
        if (decision !== "allow" && decision !== "deny") throw new UiError(400, "无效的规则决定。");
        if (!(await this.options.permissionRules!.list()).some((rule) => rule.id === command.args.sourceId))
          throw new UiError(404, "规则不属于当前权限范围。");
        assertAllowed();
        await this.options.permissionRules!.create!(command.args.sourceId!, decision);
        break;
      }
      case "permission.rules.revoke": {
        commandArgs(command, ["id"]);
        if (!(await this.options.permissionRules!.list()).some((rule) => rule.id === command.args.id))
          throw new UiError(404, "规则不属于当前权限范围。");
        assertAllowed();
        if (!(await this.options.permissionRules!.revoke(command.args.id!))) throw new UiError(404, "规则已经撤销。");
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
      case "session.rename":
        commandArgs(command, ["title"]);
        await this.app.renameSession(this.app.sessionId, command.args.title!.slice(0, 160));
        break;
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

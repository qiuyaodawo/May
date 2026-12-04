import { createHash } from "node:crypto";
import type { AgentWorkspaceController } from "@sortedyuan/may";
import type { PersistentPermissionRule } from "@sortedyuan/may/permissions";
import { UiProjection } from "./projection.js";
import type { UiCommandOutput, UiForkPoint, UiPanel, UiSnapshot } from "./protocol.js";
import { historyPage } from "./reading.js";

type ListedSession = Awaited<ReturnType<AgentWorkspaceController<{ type: string }>["listSessions"]>>[number];

function sessionTitle(session: ListedSession): string {
  return session.title ?? session.preview?.slice(0, 72) ?? "新会话";
}

export function orderSessions(sessions: readonly ListedSession[]): ListedSession[] {
  return [...sessions].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}

export function sessionResources(sessions: readonly ListedSession[], activeId: string, running: boolean) {
  return sessions.map((session) => ({
    id: session.id,
    kind: "session" as const,
    title: sessionTitle(session),
    status: session.id === activeId && running ? "running" : "idle",
    updatedAt: session.lastUsedAt,
  }));
}

export function sessionResourcesVersion(sessions: readonly ListedSession[]): string {
  return createHash("sha256")
    .update(
      JSON.stringify(orderSessions(sessions).map((session) => [session.id, session.createdAt, sessionTitle(session)])),
    )
    .digest("hex");
}

export function projectSession(durable: UiProjection, live: UiProjection | undefined, settle: boolean): UiProjection {
  const projected = new UiProjection(Infinity);
  for (const [id, block] of durable.blocks) projected.blocks.set(id, block);
  if (live !== undefined) {
    for (const [id, block] of live.blocks)
      if (
        !projected.blocks.has(id) ||
        ["running", "streaming", "awaiting-approval"].includes(projected.blocks.get(id)?.status ?? "")
      )
        projected.blocks.set(id, block);
  }
  if (settle) projected.settle();
  return projected;
}

export function linkForkPoints(
  points: readonly UiForkPoint[] | undefined,
  projected: UiProjection,
): UiForkPoint[] | undefined {
  return points?.map((point) => {
    const reply = [...projected.blocks.values()]
      .reverse()
      .find((block) => block.kind === "assistant" && block.runId === point.runId);
    return reply ? { ...point, blockId: reply.id } : point;
  });
}

export function snapshotPanels(
  directory: string,
  viewingId: string,
  running: boolean,
  panels: readonly UiPanel[] | undefined,
  showPermissionRules: boolean,
): UiPanel[] {
  return [
    {
      id: "workspace",
      title: "工作区",
      fields: [
        { label: "目录", value: directory },
        { label: "当前会话", value: viewingId },
        { label: "执行状态", value: running ? "运行中" : "空闲" },
      ],
    },
    ...(panels ?? []),
    ...(showPermissionRules
      ? [
          {
            id: "permission-rules",
            title: "持久权限规则",
            fields: [],
            actions: [{ label: "查看和管理规则", command: "permission.rules.list", args: {} }],
          },
        ]
      : []),
  ];
}

export function permissionRuleOutput(rules: readonly PersistentPermissionRule[], canCreate: boolean): UiCommandOutput {
  return {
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
      ...(!canCreate
        ? []
        : (["allow", "deny"] as const).map((decision) => ({
            label: `按此范围创建${decision === "allow" ? "允许" : "禁止"}规则`,
            command: "permission.rules.create",
            args: { sourceId: rule.id, decision },
            confirm: `确认${decision === "allow" ? "持续允许" : "持续禁止"}：${rule.description}？范围：${rule.scopeId}。禁止规则优先于允许规则。`,
          }))),
    ]),
  };
}

export function snapshotInteractions(
  projection: UiProjection | undefined,
  allowPersistent: boolean,
): UiSnapshot["interactions"] {
  if (projection === undefined) return [];
  return [...projection.interactions.values()].map((interaction) => ({
    ...interaction,
    choices: allowPersistent
      ? interaction.choices
      : interaction.choices.filter((choice) => choice.value !== "allow-persistent"),
  }));
}

export function composeSessionSnapshot(
  identity: Pick<UiSnapshot, "hostId" | "revision" | "activeId" | "product"> & { selectedId: string },
  projected: UiProjection,
  all: boolean,
  readsHistory: boolean,
  data: Omit<UiSnapshot, "version" | "blocks" | "historyPage" | "reads" | keyof typeof identity>,
): UiSnapshot {
  const blocks = [...projected.blocks.values()];
  const page = historyPage(identity.hostId, identity.selectedId, blocks);
  return {
    version: 1,
    ...identity,
    blocks: all ? blocks : page.items,
    historyPage: { nextCursor: page.nextCursor, total: page.total },
    reads: { resources: true, history: readsHistory, fields: readsHistory },
    ...data,
  };
}

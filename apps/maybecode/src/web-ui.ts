import { omitUndefined } from "@sortedyuan/may/core";
import { ApplicationUiHost, type ApplicationUiOptions } from "@sortedyuan/ui-client/application";
import { UiError, createTelemetryPanel } from "@sortedyuan/ui-client";
import type { MaybeCodeController } from "./controller.js";
import { MaybeCodeWebCommands } from "./web-commands.js";
import { formatGoal } from "./goal-commands.js";
import { userInfo } from "node:os";

export function createMaybeCodeWebHost(
  app: MaybeCodeController,
  options: Pick<ApplicationUiOptions, "events" | "closeApplication"> & { terminal?: boolean } = {},
) {
  const commands = new MaybeCodeWebCommands(app, () => host.changed());
  const listPermissionRules = app.listPermissionRules?.bind(app);
  const revokePermissionRule = app.revokePermissionRule?.bind(app);
  const createPermissionRuleFrom = app.createPermissionRuleFrom?.bind(app);
  const { git } = app;
  const workspace = git?.getWorkspaceGit?.bind(git);
  const forkPoints = git?.getForkPoints?.bind(git);
  const checkpoints = git?.getCheckpoints?.bind(git);
  const worktrees = git?.getWorktrees?.bind(git);
  const host = new ApplicationUiHost(app, {
    ...options,
    permissionActor: () => `local:${userInfo().username}`,
    ...(app.persistentRulesEnabled && listPermissionRules && revokePermissionRule
      ? {
          permissionRules: {
            list: listPermissionRules,
            revoke: revokePermissionRule,
            ...(createPermissionRuleFrom
              ? {
                  create: (id: string, decision: "allow" | "deny") =>
                    createPermissionRuleFrom(id, { decision, createdBy: `local:${userInfo().username}` }),
                }
              : {}),
          },
        }
      : {}),
    product: {
      id: "maybecode",
      title: "MaybeCode",
      resourceKind: "session",
      subtitle: "",
      suggestions: [],
    },
    commands: [
      "model.switch",
      "effort.set",
      "permission.set",
      ...(app.models.getModelCapabilities && app.models.modelCapabilitiesAvailable !== false
        ? ["model.capabilities.refresh"]
        : []),
      ...(git?.forkSession ? ["session.fork"] : []),
      ...(git?.getChanges ? ["changes.view"] : []),
      ...(git?.getWorktrees ? ["worktree.open", "worktree.delete"] : []),
      ...(git?.previewRestore && git.restoreFiles ? ["changes.restore.preview", "changes.restore.apply"] : []),
    ],
    ...omitUndefined({ workspace, forkPoints, checkpoints, worktrees }),
    contextUsage: async () => {
      try {
        const inspection = await app.inspectContext();
        if (!inspection) return undefined;
        const maxTokens = inspection.contextWindowTokens ?? inspection.inputBudgetTokens;
        const percent =
          inspection.usageRatio !== undefined
            ? Math.min(100, Math.max(0, inspection.usageRatio * 100))
            : maxTokens !== undefined && maxTokens > 0
              ? Math.min(100, Math.max(0, (inspection.effectiveTokens / maxTokens) * 100))
              : undefined;
        return omitUndefined({
          usedTokens: inspection.effectiveTokens,
          maxTokens,
          percent,
        });
      } catch {
        return undefined;
      }
    },
    badges: () => (app.permissionMode === "yolo" ? [{ label: "YOLO · Auto-approve", tone: "warning" }] : []),
    concurrentCommands: ["console.execute", "console.action", "mcp.respond", "console.cancel", "message.submit"],
    interactionCommands: ["mcp.respond", "console.cancel", "console.execute"],
    controls: () => commands.controls(),
    available: (name) => commands.available(name),
    complete: (text) => commands.suggest(text),
    submit: async (text) => {
      if (text.trimStart().startsWith("/")) throw new UiError(400, "请通过命令输入执行斜杠命令。");
      return undefined;
    },
    choices: async () => {
      const models = await app.models.listModels();
      const firstModel = models[0];
      const effort = await app.models.getReasoningEffort();
      const resetEffort =
        models.find((model) => model.name === app.models.current?.profile)?.reasoningEffort ?? effort.defaultEffort;
      return [
        ...(firstModel
          ? [
              {
                command: "model.switch",
                label: "模型配置",
                value: app.models.current?.profile ?? firstModel.name,
                options: models.map((m) => ({
                  value: m.name,
                  label: `${m.name}${m.searchStatus ? ` · ${m.searchStatus}` : ""}`,
                })),
              },
            ]
          : []),
        ...(effort.status === "known"
          ? [
              {
                command: "effort.set",
                label: "Reasoning effort",
                value: effort.overridden ? (effort.effectiveEffort ?? "default") : "default",
                options: [
                  { value: "default", label: `配置默认 (${resetEffort ?? "Provider"})` },
                  ...effort.efforts.map((value) => ({ value, label: value })),
                ],
              },
            ]
          : []),
        {
          command: "permission.set",
          label: "Permissions",
          value: app.permissionMode,
          options: [
            { value: "default", label: "Default" },
            { value: "yolo", label: "YOLO · Auto-approve" },
          ],
        },
      ];
    },
    panels: async () => [
      {
        id: "permissions",
        title: "Permissions",
        fields: [{ label: "Mode", value: app.permissionMode === "yolo" ? "YOLO · Auto-approve" : "Default" }],
      },
      {
        id: "model",
        title: "模型",
        fields: [
          { label: "当前模型", value: app.models.current?.model ?? "未知" },
          { label: "Provider", value: app.models.current?.provider ?? "未知" },
          { label: "搜索", value: app.models.current?.searchStatus ?? "未知" },
        ],
      },
      ...(app.models.getModelCapabilities && app.models.modelCapabilitiesAvailable !== false
        ? [
            {
              id: "model-capabilities",
              title: "模型能力",
              fields: capabilityFields(await app.models.getModelCapabilities()),
              actions: [{ label: "刷新能力信息", command: "model.capabilities.refresh", args: {} }],
            },
          ]
        : []),
      ...(app.getTelemetry ? [createTelemetryPanel(app.getTelemetry({ limit: 40 }))] : []),
      { id: "subagents", title: "子 Agent", ...subagentPanel(app) },
      {
        id: "recovery",
        title: "恢复",
        fields: [
          { label: "待处理项", value: String(app.listRecoveries().length) },
          { label: "处理方式", value: "使用 /recovery 查看证据并记录核查结果。" },
        ],
      },
      { id: "goal", title: "目标", fields: [{ label: "状态", value: formatGoal(app.goals.getGoal()) }] },
      ...(options.terminal
        ? [
            {
              id: "terminal",
              title: "终端",
              fields: [{ label: "共享会话", value: "MCP 交互可以在终端或当前页面处理。退出宿主会关闭 Web 服务。" }],
            },
          ]
        : []),
    ],
    execute: (command) => commands.execute(command),
  });
  return host;
}

function capabilityFields(
  capabilities: import("@sortedyuan/providers").ModelCapabilities,
): { label: string; value: string }[] {
  const names: Record<string, string> = {
    "input.text": "文本输入",
    "input.image": "图片输入",
    "input.audio": "音频输入",
    "input.file": "文件输入",
    "output.text": "文本输出",
    "output.image": "图片输出",
    "output.audio": "音频输出",
    tools: "工具调用",
    "structuredOutput.json": "JSON 输出",
    "structuredOutput.jsonSchema": "JSON Schema",
    contextCompaction: "Context 压缩",
    contextWindowTokens: "上下文窗口",
    maxInputTokens: "最大输入 Token",
    maxOutputTokens: "最大输出 Token",
    inputModalities: "目录输入模态",
    outputModalities: "目录输出模态",
    supportedParameters: "支持的请求参数",
    serviceTiers: "服务等级",
    nativeEndpoints: "原生接口",
    nativeProtocols: "原生协议",
    "reasoning.mandatory": "强制推理",
    "reasoning.defaultEnabled": "默认开启推理",
    "reasoning.persistent": "持久推理",
    "reasoning.supportsMaxTokens": "推理 Token 预算",
  };
  return [
    ...Object.entries(capabilities.fields ?? {})
      .filter((entry): entry is [string, NonNullable<(typeof entry)[1]>] => entry[1] !== undefined)
      .map(([key, field]) => ({
        label: names[key] ?? key,
        value:
          field.status === "unknown"
            ? "能力未知"
            : field.status === "unsupported"
              ? `${key.startsWith("reasoning.") && key !== "reasoning.modes" ? "否" : "不支持"} · ${field.source}`
              : `${JSON.stringify(field.value)} · ${field.source}`,
      })),
    ...(capabilities.tokenPrices
      ? [
          {
            label: "目录基础单价（美元/百万 Token）",
            value: Object.entries({
              输入: capabilities.tokenPrices.inputUsdPerMillion,
              输出: capabilities.tokenPrices.outputUsdPerMillion,
              缓存读取: capabilities.tokenPrices.cachedReadUsdPerMillion,
              缓存写入: capabilities.tokenPrices.cachedWriteUsdPerMillion,
            })
              .filter(([, price]) => price !== undefined)
              .map(([name, price]) => name + " " + price)
              .join(" · "),
          },
        ]
      : []),
    ...(capabilities.version === undefined ? [] : [{ label: "能力版本", value: capabilities.version }]),
    ...(capabilities.diagnostics?.map((item) => ({
      label: item.discovery,
      value: `${item.code} · ${new Date(item.observedAt).toISOString()}`,
    })) ?? []),
  ];
}

/** 活动请求的子任务树，条目数量有界，适合面板布局。 */
function subagentPanel(app: MaybeCodeController): {
  readonly fields: readonly { readonly label: string; readonly value: string }[];
} {
  const state = app.delegation.getState();
  const requests = app.delegation.listRequests();
  if (state === undefined && requests.length === 0) {
    return { fields: [{ label: "状态", value: "本次会话还没有子 Agent 请求。" }] };
  }
  const tasks = state?.tasks ?? requests[0]?.tasks ?? [];
  const fields = [
    {
      label: "当前请求",
      value: state === undefined ? "空闲" : `${state.status} · ${state.requestId}`,
    },
  ];
  for (const task of [...tasks]
    .sort((left, right) => left.depth - right.depth || left.id.localeCompare(right.id))
    .slice(0, 12)) {
    const detail = task.detail ?? (task.output === undefined ? "" : task.output.replace(/\s+/gu, " ").slice(0, 80));
    const status = task.limitedBy ? "limited · " + task.limitedBy : task.partial ? "partial" : task.status;
    fields.push({
      label: `${"· ".repeat(Math.max(0, task.depth - 1))}${task.role}/${task.id}`,
      value: detail === "" ? status : `${status} · ${detail}`,
    });
  }
  if (state?.budget !== undefined) {
    // 估计值也计入 token 总计，界面必须说明它不是完整用量。
    fields.push({
      label: "请求用量",
      value:
        `${state.budget.modelCalls}/${state.budget.maxModelCalls ?? "不限"} 次模型调用 · ` +
        `${state.budget.totalTokens} tokens${state.budget.usageComplete ? "" : "（含预留值计账）"}` +
        (state.budget.costComplete && state.budget.costUsd !== undefined
          ? ` · USD ${state.budget.costUsd}`
          : " · 费用未知"),
    });
  }
  const pending = requests.flatMap((request) =>
    request.tasks.filter((task) => task.status === "recovery-required").map((task) => task.id),
  );
  fields.push({
    label: "查看与恢复",
    value:
      pending.length === 0
        ? "/delegations 查看任务树，/delegations tools <任务> 查看工具记录"
        : `/delegations resolve <任务> <failed|cancelled> <核查结论>（待核对：${pending.join(", ")}）`,
  });
  return { fields };
}

export async function startMaybeCodeWebServer(
  host: ApplicationUiHost,
  options: { token: string; port?: number; browserLogin?: boolean; exit?: () => void },
) {
  try {
    const { startMaybeCodeWebServer: startServer } = await import("./web-server.js");
    return await startServer(host, options);
  } catch (error) {
    await host.close();
    throw error;
  }
}

export async function startMaybeCodeWebUI(app: MaybeCodeController, options: { token: string; port?: number }) {
  return startMaybeCodeWebServer(createMaybeCodeWebHost(app), options);
}

let capturedControlToken: string | undefined;

/** Read MAYBECODE_CONTROL_TOKEN into memory and scrub it from process.env before child processes spawn. */
export function captureMaybeCodeControlToken(): string {
  const envToken = process.env.MAYBECODE_CONTROL_TOKEN;
  if (envToken !== undefined) {
    delete process.env.MAYBECODE_CONTROL_TOKEN;
    if (envToken) capturedControlToken = envToken;
  }
  return capturedControlToken ?? "";
}

export function clearCapturedMaybeCodeControlToken(): void {
  capturedControlToken = undefined;
}

export async function runMaybeCodeWebUI(
  app: MaybeCodeController,
  options: { port?: number; readyJson?: boolean; write: (text: string) => void },
): Promise<void> {
  const envToken = process.env.MAYBECODE_CONTROL_TOKEN;
  if (envToken !== undefined) delete process.env.MAYBECODE_CONTROL_TOKEN;
  const token = envToken || capturedControlToken || "";
  capturedControlToken = undefined;
  if (!token) {
    await app.close();
    throw new Error("Set MAYBECODE_CONTROL_TOKEN (32..256 printable ASCII characters) before starting --ui web.");
  }
  const host = createMaybeCodeWebHost(app);
  const server = await startMaybeCodeWebServer(host, omitUndefined({ token, port: options.port }));
  if (options.readyJson) {
    options.write(
      `${JSON.stringify({
        type: "maybecode.web.ready",
        url: server.url,
        hostId: host.hostId,
        workspace: app.workspace,
      })}\n`,
    );
  } else {
    options.write(
      `MaybeCode Web UI: ${server.url}\nEnter MAYBECODE_CONTROL_TOKEN in the connection dialog. Closing a browser tab does not stop the agent. Ctrl+C stops the host.\n`,
    );
  }
  let closing: Promise<void> | undefined;
  let closingFailure: unknown;
  const stop = () => {
    closing ??= server.close().catch((error) => {
      closingFailure = error;
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (options.readyJson) {
    process.stdin.resume();
    process.stdin.once("end", stop);
    process.stdin.once("close", stop);
  }
  try {
    await server.closed;
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    if (options.readyJson) {
      process.stdin.removeListener("end", stop);
      process.stdin.removeListener("close", stop);
      process.stdin.pause();
    }
    stop();
    await closing;
    if (closingFailure !== undefined) throw closingFailure;
  }
}

import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { AgentDefinition, defineAgent } from "@sortedyuan/may";
import { loadMayConfig } from "@sortedyuan/config";
import { omitUndefined } from "@sortedyuan/may/core";
import {
  createReadTool,
  isProtectedRulesPath,
  permissionMutationPaths,
  resolveExistingWorkspacePath,
  resolveWritableWorkspacePath,
  searchTargetsProtectedRules,
} from "@sortedyuan/coding-tools";
import type { PermissionPolicy, PermissionRuleStore } from "@sortedyuan/may/permissions";
import {
  createBuiltinProviderAdapterRegistry,
  createModelCapabilityResolver,
  selectProviderModel,
  type ModelCapabilities,
} from "@sortedyuan/providers";
import { observabilityService } from "@sortedyuan/observability/plugin";
import { FileSessionStore } from "@sortedyuan/may/session/file-store";
import { composeDefaultPlugins, loadPluginModules, pluginsProvide, type AnyPlugin } from "@sortedyuan/may/plugin";
import { createMayAgentAdapter, loadAgentAdapter } from "@sortedyuan/gateway/adapters";
import { createModelPlugin } from "@sortedyuan/may/services/models";
import { createPermissionPlugin } from "@sortedyuan/may/services/permissions";
import { createToolsPlugin } from "@sortedyuan/may/services/runtime";
import { services } from "@sortedyuan/may/services";
import type { GatewayAgentAdapter, GatewayAgentConfig, GatewayAdapterContext } from "./gateway-types.js";

export interface MayAdapterOptions {
  plugins?: readonly AnyPlugin[];
  directory: string;
  configPath: string;
  agent: GatewayAgentConfig;
  permissionRuleStore?: PermissionRuleStore;
  definition?: (tools: () => GatewayAdapterContext["tools"]) => Promise<AgentDefinition> | AgentDefinition;
  modelCapabilities?: (refresh?: boolean) => Promise<ModelCapabilities>;
}

export async function loadGatewayAdapter(options: MayAdapterOptions): Promise<GatewayAgentAdapter> {
  if (options.agent.adapter === "may") {
    if (!options.definition) {
      const config = await loadMayConfig({ path: options.configPath });
      const plugins = options.plugins ?? (await loadPluginModules(options.agent.plugins ?? [], config.path));
      if (!pluginsProvide(plugins, services.model))
        selectProviderModel(config, options.agent.model ? { model: options.agent.model } : {});
      return createMayAdapter({ ...options, plugins });
    }
    return createMayAdapter(options);
  }
  if (options.agent.module === undefined) throw new Error("Agent adapter module is required");
  return loadAgentAdapter({ ...options.agent, module: options.agent.module }, { ...options });
}

export function createMayAdapter(options: MayAdapterOptions): GatewayAgentAdapter {
  const resolver = createModelCapabilityResolver();
  const registry = createBuiltinProviderAdapterRegistry({ resolver });
  const adapter = createMayAgentAdapter({
    agentId: options.agent.id,
    diagnostics: (application, query) =>
      application
        .getOptionalService(observabilityService)
        ?.diagnostics?.getDiagnostics({ ...query, sessionId: application.sessionId }),
    store: new FileSessionStore(join(options.directory, "agents", options.agent.id, "sessions")),
    ...(options.agent.media ? { media: options.agent.media } : {}),
    metadata: (conversationId) => ({ maybeclaw: { agentId: options.agent.id, conversationId } }),
    definition:
      options.definition ??
      (async (source, context) => {
        const config = await loadMayConfig({ path: options.configPath });
        const selected = options.plugins ?? (await loadPluginModules(options.agent.plugins ?? [], config.path));
        const defaults = [
          createModelPlugin({
            create: () =>
              registry.create(selectProviderModel(config, options.agent.model ? { model: options.agent.model } : {})),
          }),
          createPermissionPlugin({
            create: () => createGatewayPermissionPolicy(options, () => context()?.permissionScope),
          }),
          createToolsPlugin({
            id: "maybeclaw.tools",
            create: () => {
              const tools = options.agent.readDirectory ? [createReadTool({ cwd: options.agent.readDirectory })] : [];
              return () => [...tools, ...source()];
            },
          }),
        ];
        return defineAgent({
          requestRecording: options.agent.requestRecording ?? "required",
          providerBodyRecording: options.agent.providerBodyRecording,
          plugins: composeDefaultPlugins(defaults, selected),
          ...omitUndefined({
            permissionRuleStore: options.permissionRuleStore,
            instructions: options.agent.instructions,
          }),
          ...(options.agent.runBudget ? { runBudget: options.agent.runBudget } : {}),
        });
      }),
  });
  if (options.modelCapabilities !== undefined) return { ...adapter, modelCapabilities: options.modelCapabilities };
  if (options.definition !== undefined || pluginsProvide(options.plugins ?? [], services.model)) return adapter;
  return {
    ...adapter,
    modelCapabilities: async (refresh = false) => {
      const config = await loadMayConfig({ path: options.configPath });
      const selected = options.plugins ?? (await loadPluginModules(options.agent.plugins ?? [], config.path));
      if (pluginsProvide(selected, services.model)) {
        throw new Error("自定义 Model 插件需要自行提供模型能力查询。");
      }
      return resolver.resolve(selectProviderModel(config, options.agent.model ? { model: options.agent.model } : {}), {
        refresh,
      });
    },
  };
}

export function createGatewayPermissionPolicy(
  options: Pick<MayAdapterOptions, "agent" | "directory" | "permissionRuleStore">,
  scope: () => string | undefined,
): PermissionPolicy {
  return async (check) => {
    const configured = options.agent.permissions?.[check.tool.name];
    const decision =
      configured ??
      (["list_agents", "delegate_tasks", "send_message", "wait_for_messages", "handoff_task", "read"].includes(
        check.tool.name,
      )
        ? "allow"
        : "ask");
    if (decision === "deny" || options.permissionRuleStore === undefined) return decision;
    const root = options.agent.readDirectory ?? process.cwd();
    if (["delete", "move", "apply_patch"].includes(check.tool.name)) {
      const rules = join(await realpath(options.directory), "permission-rules.json");
      const targets = permissionMutationPaths(check.tool.name, check.input);
      for (const path of targets) {
        const target = await resolveWritableWorkspacePath(root, path);
        if (isProtectedRulesPath(target.absolute, rules)) return "deny";
      }
    }
    if (["read", "write", "edit", "grep", "glob"].includes(check.tool.name)) {
      const inputPath =
        check.input && typeof check.input === "object" && "path" in check.input && typeof check.input.path === "string"
          ? check.input.path
          : undefined;
      if (inputPath !== undefined || check.tool.name === "grep" || check.tool.name === "glob") {
        const target = await resolveWritableWorkspacePath(root, inputPath ?? ".");
        const protectedPath = join(await realpath(options.directory), "permission-rules.json");
        if (
          check.tool.name === "grep" || check.tool.name === "glob"
            ? searchTargetsProtectedRules(check.tool.name, check.input, target.absolute, protectedPath)
            : isProtectedRulesPath(target.absolute, protectedPath)
        )
          return "deny";
      }
    }
    if (configured === undefined && (check.tool.name !== "read" || !options.agent.readDirectory)) return decision;
    const actorScope = scope();
    if (typeof actorScope !== "string" || actorScope.trim().length === 0)
      throw new Error("持久权限检查需要宿主提供当前发起者身份。");
    let grantKey: string;
    let description: string;
    if (check.tool.name === "read" && options.agent.readDirectory) {
      if (
        !check.input ||
        typeof check.input !== "object" ||
        !("path" in check.input) ||
        typeof check.input.path !== "string"
      )
        throw new TypeError("read 权限检查需要文件 path。");
      const file = await resolveExistingWorkspacePath(options.agent.readDirectory, check.input.path, {
        allowHardLinks: false,
      });
      grantKey = JSON.stringify(["read-file-v1", file.absolute]);
      description = `Agent：${options.agent.id}；身份：${actorScope}；操作：读取文件 ${file.absolute}。`;
    } else {
      const input = JSON.stringify(check.input);
      if (input === undefined) throw new TypeError("持久权限参数必须具有 JSON 表示。");
      const restored: unknown = JSON.parse(input);
      if (!isDeepStrictEqual(restored, check.input)) {
        throw new TypeError("持久权限参数必须能够通过 JSON 无损保存与读取。");
      }
      grantKey = `exact-input-v1:${createHash("sha256")
        .update(JSON.stringify([check.tool.name, restored]))
        .digest("hex")}`;
      description = `Agent：${options.agent.id}；身份：${actorScope}；工具：${check.tool.name}；范围：与当前审批相同的工具参数。`;
    }
    return {
      decision,
      grantKey,
      persistent: {
        scopeId: JSON.stringify([
          "maybeclaw-v1",
          resolve(options.directory),
          options.agent.id,
          options.agent.readDirectory ? await realpath(options.agent.readDirectory) : null,
          actorScope,
        ]),
        description,
      },
    };
  };
}

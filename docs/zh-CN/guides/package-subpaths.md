# 迁移到组件公开子路径

[English](../../en/guides/package-subpaths.md) | **简体中文**

应用或插件使用下表中的组件包时，按照本文更新。这是包路径的破坏性变更。
当前 workspace 提供下列子路径；从 registry 安装时，需要选择已经包含这些导出的
发布版本。升级之前检查目标包的 changelog。

| 原导入路径                                  | 公开导入路径                                       |
| ------------------------------------------- | -------------------------------------------------- |
| `@sortedyuan/may/config`                    | `@sortedyuan/config`                               |
| `@sortedyuan/may/goals`                     | `@sortedyuan/goals`                                |
| `@sortedyuan/may/goals/plugin`              | `@sortedyuan/goals/plugin`                         |
| `@sortedyuan/may/history-memory`            | `@sortedyuan/history-memory`                       |
| `@sortedyuan/may/application/git-workspace` | `@sortedyuan/git-workspace`                        |
| `@sortedyuan/may/core/plugins`              | `@sortedyuan/may/plugin/built-ins`                 |
| `@sortedyuan/may/context/model-summarizer`  | `@sortedyuan/may/context`                          |
| `@sortedyuan/may/session/catalog`           | `@sortedyuan/may/session`                          |
| `@sortedyuan/application`                   | `@sortedyuan/may` 或 `@sortedyuan/may/application` |
| `@sortedyuan/core`                          | `@sortedyuan/may/core`                             |
| `@sortedyuan/context`                       | `@sortedyuan/may/context`                          |
| `@sortedyuan/session`                       | `@sortedyuan/may/session`                          |
| `@sortedyuan/permissions`                   | `@sortedyuan/may/permissions`                      |
| `@sortedyuan/skills`                        | `@sortedyuan/may/skills`                           |
| `@sortedyuan/file-storage`                  | `@sortedyuan/may/storage`                          |
| `@sortedyuan/plugin`                        | `@sortedyuan/may/plugin`                           |
| `@sortedyuan/plugin-services`               | `@sortedyuan/may/services`                         |
| `@sortedyuan/goal`                          | `@sortedyuan/goals`                                |
| `@sortedyuan/plugin-goals`                  | `@sortedyuan/goals/plugin`                         |
| `@sortedyuan/plugin-history-memory`         | `@sortedyuan/history-memory`                       |
| `@sortedyuan/provider-<protocol>`           | `@sortedyuan/providers/<protocol>`                 |
| `@sortedyuan/plugin-delegation`             | `@sortedyuan/coordination/delegation`              |
| `@sortedyuan/plugin-mcp`                    | `@sortedyuan/mcp/plugin`                           |
| `@sortedyuan/plugin-observability`          | `@sortedyuan/observability/plugin`                 |
| `@sortedyuan/plugin-agent-adapters`         | `@sortedyuan/gateway/adapters`                     |
| `@sortedyuan/plugin-agent-adapters/rpc`     | `@sortedyuan/gateway/rpc`                          |
| `@sortedyuan/plugin-delivery`               | `@sortedyuan/gateway/delivery`                     |
| `@sortedyuan/plugin-web-api`                | `@sortedyuan/gateway/web-api`                      |
| `@sortedyuan/keybindings`                   | `@sortedyuan/tui/keybindings`                      |
| `@sortedyuan/plugin-models`                 | `@sortedyuan/may/services/models`                  |
| `@sortedyuan/plugin-runtime`                | `@sortedyuan/may/services/runtime`                 |
| `@sortedyuan/plugin-permissions`            | `@sortedyuan/may/services/permissions`             |
| `@sortedyuan/plugin-skills`                 | `@sortedyuan/may/services/skills`                  |
| `@sortedyuan/plugin-coordination`           | `@sortedyuan/coordination/plugin`                  |
| `@sortedyuan/session-tools`                 | `@sortedyuan/may/session/tools`                    |

`@sortedyuan/config/schema` 提供共享 JSON Schema，`@sortedyuan/may/session/file-store`
提供文件 Session 存储。`plugin-services/models`、`runtime`、
`permissions` 和 `skills` 分别使用 `may/services/models`、`runtime`、
`permissions` 和 `skills`。Provider 协议包括 `openai`、`openai-compatible`、
`anthropic`、`gemini`、`deepseek`、`kimi` 和 `zhipu`。OpenAI-compatible HTTP
辅助函数使用 `@sortedyuan/providers/openai-compatible/http`。
RPC 示例使用 `@sortedyuan/gateway/examples/rpc-file-agent`。

1. 将 `package.json` 中的原依赖替换为目标包，选择包含这些导出的版本。
   依赖名称使用包名。例如，导入 `@sortedyuan/goals/plugin` 时安装 `@sortedyuan/goals`。
2. 更新源码导入、重新导出、模块解析调用和配置中的模块路径。
   插件工厂继续返回 `PluginDefinition` 对象；配置加载的插件模块需要导出该对象。
3. 重新安装依赖并更新使用方项目的 lockfile，编译应用和使用这些 API 的插件包。
4. 在使用方应用中验证插件激活、资源清理和 Session 状态恢复。
   生命周期说明见[插件指南](plugins.md)。

下面的片段使用应用提供的实际 Model `model` 和已经打开的 Session `session`：

```ts
import { createModelPlugin } from "@sortedyuan/may/services/models";
import { createSessionHistoryTool } from "@sortedyuan/may/session/tools";

const plugin = createModelPlugin({ create: () => model });
const historyTool = createSessionHistoryTool({ source: session });
```

`@sortedyuan/may/services` 导出服务标识、注册表和工厂元数据，组件工厂通过各自子路径
导入。插件继续独立管理身份、配置、激活和替换。重新打开已有 Session 时，保留应用配置中明确
指定的插件 ID。

[发布清单](../../../scripts/release-packages.json)包含 19 个包，其中包括 `@sortedyuan/lsp-tools`。Telegram 和 Feishu
渠道属于 MaybeClaw 的内部模块。
仓库通过 `pnpm release:check`、指定外部目录的 `pnpm test:package:release` 和
`pnpm test:package:plugin` 验证。这些安装检查在仓库外安装 tarball，插件检查运行
公开子路径测试。命令见[发布验证指南](npm-release.md)。

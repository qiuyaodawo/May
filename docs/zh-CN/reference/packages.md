# Package 参考

[English](../../en/reference/packages.md) | **简体中文**

通过本页查找 package、公开导入路径和相关配置指南。可复用框架代码位于
`packages/`，可执行产品位于 `apps/`。应用依赖 package，package 的导入保持在
可复用代码范围内。

各包通过自己的 `package.json` 声明当前版本。仓库要求 Node.js `>=22.16.0` 和
pnpm `12.4.2`。公开 API 和持久化格式的稳定性见
[兼容性与稳定性](compatibility.md)。本页列出的导入路径属于 package exports；
安装和发布范围由仓库的发布配置管理。

`@sortedyuan/may` 包含下列框架模块；安装一次即可通过公开子路径导入所需能力。
Providers、Gateway、外部集成与 UI 使用各自的包。发布清单包含 19 个包。

## 根据任务选择 package

| 目标                          | 使用入口                                              | 通常需要补充                                                     |
| ----------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------- |
| 在内存中运行模型与工具循环    | `@sortedyuan/may/core`                                | Provider adapter                                                 |
| 定义可复用的 Agent 行为与策略 | `@sortedyuan/may` 的 `defineAgent()`                  | `@sortedyuan/may/core` 的 `ToolRegistry`                         |
| 构建持久化单 Session Agent    | `AgentDefinition.open()` 或 `AgentApplication.open()` | `@sortedyuan/may/session`、`@sortedyuan/may/context`、权限和工具 |
| 管理多个 Session              | `@sortedyuan/may` 的 `AgentWorkspace`                 | `@sortedyuan/may/session` 的 `SessionCatalog`                    |
| 协调团队和远程 Worker         | `@sortedyuan/coordination`                            | Agent definition、持久化存储和宿主策略                           |
| 持续执行持久化目标            | `@sortedyuan/goals`                                   | 宿主 Agent 和有界 continuation 策略                              |
| 根据时间或事件触发任务        | `@sortedyuan/scheduler`                               | SQLite 存储和幂等 dispatcher                                     |
| 评估不同配置的任务结果        | `@sortedyuan/eval`                                    | Execution adapter、隔离环境、evaluator 和报告                    |
| 通过生命周期 Hook 扩展应用    | `@sortedyuan/may/plugin`                              | `@sortedyuan/may/services` 和可复用插件                          |
| 构建终端 Agent                | Application controller                                | `@sortedyuan/tui` 及其 `keybindings` 子路径                      |
| 构建浏览器 Agent              | `UiHost` 或 `ApplicationUiHost`                       | `@sortedyuan/ui-client` 和 `@sortedyuan/web-ui`                  |
| 构建编码 Agent                | Application controller                                | `@sortedyuan/coding-tools` 和执行隔离策略                        |
| 根据配置选择模型              | `@sortedyuan/config`                                  | `@sortedyuan/providers`                                          |
| 通过工具读取持久化历史        | `@sortedyuan/may/session/tools`                       | 活动 `Session` 或 `AgentApplication`                             |
| 校验并保存图片回复            | `@sortedyuan/media`                                   | 读取 URL 或文件来源的宿主 `MediaReader`                          |
| 追踪执行过程和查看诊断        | Core 的 `Tracer` 接口                                 | `@sortedyuan/observability`                                      |
| 使用或导出 MCP 能力           | `@sortedyuan/mcp`                                     | 权限和经过审查的宿主服务                                         |

包含 Session、审批、Context 管理和关闭资源的完整应用流程见
[构建 Agent](../guides/building-an-agent.md)。

## Runtime 与 Application

### `@sortedyuan/may/storage`

独立的本地文件协调接口导出 `withFileAccess`、`acquireFileLock`、`acquireFileLockSync`、
`writeFileDurable`、`replaceJournalFile`、`syncDirectory` 和 `hasErrorCode`。Session、配置、
媒体、MCP 凭据与投递存储共同使用这个模块。参阅[协调本地文件访问](../guides/custom-storage.md#协调本地文件访问)。

### `@sortedyuan/may/core`

与 provider 无关的执行内核，导出 `May`、`Model`、`Tool`、`Context`、
`ToolExecutor`、`ToolScheduler` 和 `InMemoryContext`。它执行模型与工具 Step、
传递流式事件、调度工具并传播取消信号。存储、provider 选择、应用配置、权限策略
和 UI 由宿主应用提供。它还导出依次执行异步状态修改的 `AsyncStateSerializer`，以及复制对象并
去掉值为 `undefined` 的字段、同时把这些字段的类型改为可选字段的 `omitUndefined()`。

`MayError` 提供有类型的 `code` 和可选的 `cause`。可以捕获
`@sortedyuan/providers` 的 `ProviderError` 或 `@sortedyuan/lsp-tools` 的
`LspError` 处理对应领域的错误。需要针对某种错误执行恢复操作时，捕获具体的子类。

`ToolRegistry` 实现 `Iterable<Tool>`，提供 `register()`、原子 `registerAll()`、
`has()`、`get()`、`require()`、`size`、`names()`、`values()`、`definitions()`、
`clone()`、迭代和静态 `compose()`。有歧义的名称会抛出
`DuplicateToolNameError`。Registry 保留原始 Tool 身份，并检查注册后的 descriptor
数值和引用是否被替换；注册阶段保留 schema 引用，不进行深度冻结。

`May` 在构造时保存 iterable 成员快照。每次 Run 使用 `ToolRegistry.snapshot()`
冻结复制后的 descriptor 和 schema，并捕获回调。可选的追加式 `toolSource`
在每次 Run/continue 时解析一次；授权绑定工具定义和宿主版本。
`@sortedyuan/may/plugin/built-ins` 导出 `createToolLoopGuardPlugin`、
`createToolInputRepairPlugin` 和 `createSecretObfuscatorPlugin`，分别提供重复调用拦截、
Schema 驱动入参自修复和出站密钥脱敏。参阅
[自定义工具](../guides/custom-tool.md)和 [Core README](../../../packages/may/docs/core/README.md)。

### `@sortedyuan/may` 和 `@sortedyuan/may/application`

Core 之上的 headless 编排层，导出：

- `AgentDefinition` 和 `defineAgent()`：定义可复用行为与策略；
- `AgentApplication`：管理一个活动的持久化 Session；
- `AgentWorkspace`：管理活动 Session 选择和 Catalog 更新；
- `AgentController` 和 `AgentWorkspaceController`：提供与 UI 无关的控制接口。

Definition 创建时保存工具 iterable 成员快照。每次 `open({ store, ... })` 创建
独立的 application/Session 生命周期，宿主提供存储、身份和 metadata。Definition
引用的 Model、Context factory、executor 和 scheduler 仍由调用方拥有；多次打开
应用会复用这些对象。Session 保存 Context 检查和压缩结果。应用可以安装
`session_history` 和工具呈现支持。

`AgentWorkspace` 与 `AgentWorkspace.open` 使用泛型参数顺序
`<Event, Extension, Compaction, Run, Application>`。
`@sortedyuan/git-workspace` 导出 `ProjectGitWorkspace` 及 checkpoint、diff、
restore 和 worktree 类型，用于宿主控制的 Git 操作，同时导出 `openShadowGitSnapshotStore`，
提供仓库外无锁影子 Git 快照与两阶段可撤销恢复（`stageRevert`、`clearRevert`、`commitRevert`）。
参阅[Agent 与 Application](../concepts/agent-application.md)和
[Application README](../../../packages/may/docs/application/README.md)。

### `@sortedyuan/coordination`

`CoordinationRuntime` 在单个 coordinator 管理下执行宿主定义的 DAG。
`pipeline()` 和 `parallelTasks()` 生成相同的任务图结构。
`createApplicationAgent()` 为每个任务执行方打开独立 Session，路由审批请求，
支持单 Run 预算和基于证据的恢复。`onOpen` 在首次提交输入之前绑定 Session
专用辅助对象。

`createAttachedApplicationAgent()` 将宿主持有的 application 绑定到任务。宿主
提供 Session 所有权和每轮 submit 选项；adapter 管理输入身份、安全 yield 和
取消信号，拒绝第二次并发认领，application 的打开和关闭由宿主负责。
`CreateCoordinationOptions.sessionIds` 将根任务绑定到现有 Session。
`TaskSpec.files` 声明任务可以修改的工作区相对文件。

可选能力需要宿主显式授权：

- `delegate_tasks`：创建嵌套任务、安全 yield 和带身份的唤醒轮次，受任务数量、
  深度和轮次限制；
- `send_message` / `wait_for_messages`：有界持久化平级消息和每轮收件箱；
- `handoff_task`：通过明确的上下文摘要和持久化执行方历史，将逻辑任务转交给
  新 Agent Session；
- `retryTask()`：宿主创建新的 Attempt；
- `rewriteGraph()`：宿主原子修改尚未提交的后续节点。

委派、消息和移交策略默认拒绝。恢复过程核实未知副作用，然后才继续安排任务。
Runtime 尚未启动且没有活动执行时，`resolveRecovery()` 也接受 queued 和 waiting
任务。

| 导入路径                              | 用途                                                                                |
| ------------------------------------- | ----------------------------------------------------------------------------------- |
| `@sortedyuan/coordination`            | Runtime、任务图构造、Agent adapter、策略和资源接口                                  |
| `@sortedyuan/coordination/file-store` | `FileCoordinationStore` 本地单写入者协作日志                                        |
| `@sortedyuan/coordination/remote`     | 远程叶子 Worker、持久化回执和鉴权传输                                               |
| `@sortedyuan/coordination/plugin`     | `createCoordinationPlugin`，负责任务图的创建、恢复和释放                            |
| `@sortedyuan/coordination/delegation` | `createDelegationPlugin` 和 `createWorkspaceFilesPlugin`，提供子 Agent 和工作区文件 |

`delegation` 入口还提供 `host`、`budget`、`files`、`configuration`、`instructions` 和
`types` 子路径。只有 `delegation` 系列入口引入 `@sortedyuan/coding-tools` 和
`@sortedyuan/mcp`；这两个包是 `@sortedyuan/coordination` 的安装依赖。
参阅[可复用插件 package](../guides/plugins.md#可复用插件-package)。

主入口 `@sortedyuan/coordination` 导出的 `FileSharedBudget` 管理共享用量预留，
`FileArtifactStore` 保存不可变且限定作用域的文本产物。`TaskWorkspaceManager` 管理隔离
文件副本，`WorktreeTaskWorkspaceManager` 管理带冲突分支保留的隔离 Git worktree；应用
修改需要宿主操作。主入口还导出防死锁按流限流的 `createStreamConcurrencyLimiter` /
`createStreamConcurrencyModel`，以及支持可选后台委派查询与中途引导的 `createDelegatedTaskTools`。
这些资源使用本地所有权和日志。远程 Worker 保存各自的回执，单个 coordinator 管理调度；
当前传输没有高可用或多写入者故障切换。

参阅[任务图](../guides/coordination.md)、[共享资源](../guides/coordination-resources.md)、
[Attempt 与任务图修订](../guides/coordination-lifecycle.md)、
[远程 Worker](../guides/coordination-remote.md)和
[MaybeCode 团队](../guides/maybecode-team.md)。

### `@sortedyuan/goals`

持久化目标状态、有界 continuation 和模型可见目标工具通过公开的 Agent、Model
和 Context 接口组合。宿主提供执行能力和 continuation 策略。参阅
[目标执行](../guides/goals.md)。

### `@sortedyuan/scheduler`

持久化调度支持一次性时间、包含 timezone 的五字段 cron、宿主发布事件、原子
事件去重和重启后的可靠提交。宿主调用 `start()` 或 `tick()`，管理 Agent 执行、
权限、并发和结果投递。`@sortedyuan/scheduler/sqlite-store` 导出独占 SQLite 存储。
Dispatcher 幂等性、misfire 策略和恢复见[调度指南](../guides/scheduler.md)。

### `@sortedyuan/eval`

`EvalRunner` 校验并将带版本的 Case 和 Variant 展开为 Trial，在隔离环境中执行，
调用独立 evaluator 并生成持久化 Report。Runtime outcome 和 task verdict
分别记录在报告字段中。

| 导入路径                        | 用途                                                                        |
| ------------------------------- | --------------------------------------------------------------------------- |
| `@sortedyuan/eval`              | 类型、registry、校验、runner、环境、evaluator、报告、命令和 telemetry       |
| `@sortedyuan/eval/application`  | `createApplicationExecutionAdapter()`，使用全新 application Session         |
| `@sortedyuan/eval/coordination` | `createCoordinationExecutionAdapter()` 和 `EvalTrialBudget`，使用全新任务图 |
| `@sortedyuan/eval/file-store`   | `FileEvalStore`，独占本地实验存储                                           |

Adapter 需要版本、全新执行资源和已绑定的 Trial 预算。Suite module 和命令
evaluator 执行可信宿主代码。取消和重启保留未知副作用证据，供宿主核实恢复。
参阅[评估 Agent 任务结果](../guides/eval.md)。

### `@sortedyuan/may/plugin`

限定 scope 的插件宿主提供带类型和版本的 service、依赖校验、配置 schema、
状态迁移、有序生命周期 Hook、资源清理和串行组合修改。Application 将插件与
Agent definition、runtime factory 和持久化 Session 集成。参阅
[插件、Service 与生命周期 Hook](../guides/plugins.md)。

### `@sortedyuan/may/services` 与可复用插件

共享 service token 和有序 registry 描述 Tool、instruction、Model 和 Context
贡献。Application 通过 `applicationServices` 重新导出 token，并通过 plugin
factory 组合直接传入的配置。

[插件目录](../guides/plugins.md#可复用插件-package)列出 May、Coordination、MCP、
Observability 和 Gateway 的工厂 API。Telegram 和 Feishu 渠道属于 MaybeClaw。
`@sortedyuan/gateway/rpc` 和 `@sortedyuan/gateway/examples/rpc-file-agent`
分别提供 RPC adapter 和示例。
产品插件组合位于各应用的 `src/plugins/`。`pnpm test:package:plugin` 验证独立安装
的 tarball 及其完整运行时依赖。

### `@sortedyuan/gateway`

Gateway 扩展通过 `/adapters` 提供 Agent adapter，通过 `/rpc` 提供 RPC，
通过 `/delivery` 提供持久投递，通过 `/web-api` 提供 HTTP 服务管理。
宿主提供身份验证、产品路由、渠道实现和应用策略。完整宿主示例见
[MaybeClaw](../guides/maybeclaw.md)。

### `@sortedyuan/may/skills`

提供 Agent Skills 发现、解析、有界资源读取和 Session 激活。Application 将
Skills 与持久化状态和动态 Context 指令组合。参阅[Agent Skills](../guides/skills.md)。

### `@sortedyuan/observability`

Tracing 和诊断实现 Core 的可选 `Tracer` 接口。导出包括 `BasicTracer`、确定性
采样、不可变完成 span、内存及串行有界 processor，以及内存、JSON console 和
本地 JSONL exporter。`OpenTelemetryTracer`、`OpenTelemetryMetricRecorder` 和
`createOtlpTelemetry()` 接入外部 telemetry。`DiagnosticsStore` 和 `TaskAssessment`
提供应用诊断及任务评估。

Core、Application、Session、Model 和工具 context 显式传播 trace identity。
宿主管理 processor 生命周期和资源清理。参阅
[可观测性与 Tracing](../guides/observability.md)。

### `@sortedyuan/mcp`

Client pool 连接配置的 stdio 或 Streamable HTTP 端点，协商 MCP，并将发现的
工具转换为 Core `Tool`。模型可见名称带 namespace 并检查冲突。调用传播取消、
progress 和可选注入 tracing。打开 pool 的应用必须关闭 pool 及其拥有的进程。
Server 状态、生命周期事件和有界、经过净化的 stderr 支持诊断。

`catalog()` 返回带版本的 metadata。`refresh()` 和 `reconnect()` 更新 pool；
`toolSource: () => pool.tools` 为每次 Run 绑定不可变工具集合。宿主控制的
resource/template、prompt、completion 和 watch 使用有界内容及显式附件。
其他导出包括：

- `McpInteractionBroker`：显式启用的有界 form/URL 交互、有归属的现代 MRTR
  continuation、取消和过期；
- `McpHostServices` 和端点 `host` 开关：经过审查的 Roots/Sampling；
  `createMcpModelSampler()` 执行隔离、有界 provider 调用，关闭工具执行，并且
  无法读取 Session Context；
- `McpTaskJournal`、`parseMcpTask`、`mcpTaskToUserMessage` 和 pool task API：
  显式启用的现代 Task、持久化所有权和显式结果附件；
- `pool.openApp`、`mcpAppSandboxResponse` 和 `@sortedyuan/mcp/apps-browser`：浏览器
  App，要求用户同意并限制 origin 和 CSP；
- `@sortedyuan/mcp/server`：`createMayMcpServer()`，具有鉴权、授权和明确公开结果投影
  的 tool/resource/prompt 导出。

原生 OAuth 和基于 OS keyring 的加密凭据 vault 为可选能力。旧协议交互要求
显式使用单操作进程或 Session。Server 导出由宿主启动监听并选择公开能力。
参阅 [MCP 工具](../guides/mcp.md)、[认证](../guides/mcp-auth.md)、
[Task](../guides/mcp-tasks.md)、[App](../guides/mcp-apps.md)和
[Server 编写](../guides/mcp-server.md)。

## 状态与策略

### `@sortedyuan/may/context`

可替换的 Context factory 和压缩策略包含内存托管 Context、检查、自动压缩、
summary-tail、history-reference、裁剪、`createIncrementalInstructionTracker`（基于 epoch
的稳定前缀增量指令）、`EmergencyOverflowShrinkStrategy`（多级溢出兜底缩容）和
`ShakeCompactionStrategy`（零 LLM 机械卸载）。`@sortedyuan/may/context`
提供模型摘要能力，`@sortedyuan/may/context/checkpoint` 导出 `createContextCheckpointTools` /
`createContextCheckpointPlugin`，支持模型自控探索性 checkpoint 与回退。
Context 保存当前模型可见内容，Session 保留持久化历史。参阅
[Context 与持久化历史](../concepts/context-and-history.md)。

### `@sortedyuan/may/session`

持久化对话身份和事实包括串行提交、continuation、事件历史、基于 cursor 的
查询、内存存储和 `Session.fork()` 分支。`@sortedyuan/may/session/file-store` 提供 JSONL
存储，`@sortedyuan/may/session` 提供内存和文件 Catalog。Catalog 发现 Session，
Session Store 读取并追加单个 Session 的记录。参阅
[配置 Session 存储](../guides/custom-storage.md)和
[Session、Run 与 Step](../concepts/session-run-step.md)。

### `@sortedyuan/may/permissions`

Headless `ToolExecutor` 评估 `PermissionPolicy`、发布审批请求并接受允许或拒绝决定，
其中拒绝决定支持附带可选 `feedback` 反馈给模型并记录在 Session 历史中。Session grant 在
配置的 executor 生命周期内有效。`createDeclarativePermissionPolicy` 评估有序 glob/前缀规则，
`createPlanModePermissionPolicy` 强制只读并仅允许修改配置的计划文件。`PermissionRuleStore`、
`PersistentPermissionRule` 和 `InMemoryPermissionRuleStore` 支持持久化审批规则；
`@sortedyuan/may/permissions/file-store` 导出 `FilePermissionRuleStore`。宿主提供审批 UI 和
需要的执行隔离。作用域、过期和撤销见[权限策略](../guides/permission-policy.md)。

### `@sortedyuan/config`

加载并校验 provider 连接、model profile 和应用自有配置。`@sortedyuan/config/schema`
导出 JSON Schema。Runtime 的 `apps` 值为通用结构；内置编辑器 schema 另外描述
MaybeCode 配置。第三方应用自行校验它们的应用配置区段。参阅
[配置参考](configuration.md)。

## 模型与 Provider

### `@sortedyuan/providers`

`ProviderAdapterRegistry` 提供实例级内置 adapter 注册、配置模型选择和 capability
解析。各协议实现也可以单独使用：

| 导入路径                                  | 协议                                   |
| ----------------------------------------- | -------------------------------------- |
| `@sortedyuan/providers/openai`            | OpenAI Responses API 和原生压缩        |
| `@sortedyuan/providers/openai-compatible` | Chat Completions 兼容协议的共享能力    |
| `@sortedyuan/providers/anthropic`         | Anthropic Messages API                 |
| `@sortedyuan/providers/deepseek`          | DeepSeek Chat, Responses, Messages     |
| `@sortedyuan/providers/zhipu`             | 智谱 GLM Chat                          |
| `@sortedyuan/providers/kimi`              | Kimi Chat                              |
| `@sortedyuan/providers/gemini`            | Google Gemini 原生流式 GenerateContent |

`google-gemini` 使用 `@sortedyuan/providers/gemini` 的 `GeminiModel`，支持 system
指令、媒体输入、工具调用及结果、结构化输出。原生响应 parts 按顺序保存在 assistant
的 `modelState` 中，包含用于继续请求的 `thoughtSignature`。输入用量包含缓存
token，输出用量包含推理 token，服务端未报告的明细字段保持缺失。
JSON/schema 响应需要通过校验，不符合要求的服务端输出会产生错误并保留用量记录。
选项、媒体来源、错误和真实服务检查见[包参考](../../../packages/providers/docs/gemini/README.md)。

`@sortedyuan/providers/openai-compatible/http` 导出 `readSseData` 和 `parseRetryAfterMs`。
SSE 解码使用 `eventsource-parser`，支持 LF、CRLF 和 CR，并接受 EOF 之前没有
空白行的最后一个事件。中止或提前结束迭代会释放响应 body。Retry-After 支持
秒数，包括小数，以及 HTTP 日期；返回毫秒数，缺失或无法识别时返回 `undefined`。

Chat Completions chunk 中的顶层 `error` 会立即使流失败。可读的 server
`message`、`type` 和 `code` 保留在错误消息中；无法读取的 error 结构产生明确
诊断。失败流不发送 `response.completed`，后续 `[DONE]` 或 `finish_reason`
保持失败状态。根入口还导出 `BUILTIN_MODEL_CATALOG` / `lookupModelCatalogEntry` /
`resolveModelPricing`（离线上下文窗口与 USD 定价目录）、`compileCachePolicy`（多断点
缓存策略编译）和 `FallbackModel` / `withModelFallback`（带主模型冷却期的有序降级）。
`RetryingModel` 新增独立断网重试预算并包裹原生上下文压缩，OpenAI 兼容适配器支持本机回环
端点省略 `Authorization`。参阅[自定义 Model](../guides/custom-model.md)和
[Provider 兼容性](compatibility.md)。

## 工具与媒体

### `@sortedyuan/coding-tools`

限定 workspace 的 read、edit、write 和 shell 工具支持编码应用。`read` 支持大文件流式
分段读取、可选行号与内容短哈希锚点、目录列表、图片元数据和模糊路径建议；`edit` 支持
三级渐进容错匹配、LCS 混合换行保留、单次多处替换和行投票 `missHint` 提示。包还导出
`createDeleteTool`、`createMoveTool`、`createApplyPatchTool`、`createQuestionTool`、
`createTodoTool`、`scanShellCommand`（零依赖 Bash/PowerShell 静态命令与破坏性 Git 扫描）
及 `minimizeShellOutput`（配合字素安全头尾截断与落盘的命令噪声压缩）。Read、edit 和
write 接受宿主提供的路径锁 `guard`，用于并发 executor。
`@sortedyuan/coding-tools/instructions` 导出指令加载（含按需子目录祖先加载
`loadSubdirectoryInstructions`），`@sortedyuan/coding-tools/change-preview` 导出编码变更预览。

`codingRuntimeInstructions()` 生成 workspace、操作系统、shell、Agent 角色、
Session 来源和权限字段。`shellRuntimeInstructions()` 提供 shell 语法指导。
项目指令包含绝对来源路径。参阅
[MaybeCode 指令组合](../guides/maybecode-instructions.md)。

在 host 模式下，Shell 命令以宿主进程权限执行。PowerShell 最后一条命令成功时返回
`exitCode: 0`；最后一条命令失败时保留最近的非零 native 退出状态，无法获得时
返回 `1`。`exit N` 返回 `N`。后续命令成功时，之前的 non-terminating error
仍保留在 `stderr` 中。权限和隔离要求见[自定义工具](../guides/custom-tool.md)。

前台 `shell` 命令超时后，`CODING_TOOL_COMMAND_TIMEOUT` 会附上已收到的输出片段。
如果已保存原始输出，错误信息还会给出目录。需要在后台执行命令时，可将已打开的
`CodingExecutionEnvironment` 传给 `createShellJobTool({ cwd, execution })`，
创建非交互式工具 `shell_job`。使用默认的可写工作区工具和权限策略时，MaybeCode
会为主 Agent 注册该工具。默认模式下，启动命令需要审批，查询或停止本次 Run
已启动的任务无需再次审批。

- `start` 接受 `command` 和可选的 `timeoutMs`（默认 120000，最大 600000），
  启动后返回 `jobId`，无需等待命令退出。让命令在它自己的 Shell 中保持前台运行，
  以便执行环境跟踪进程。
- `poll` 接受 `jobId` 和可选的 `waitMs`（0–60000，默认 0），最多等待指定时间，
  命令退出后提前返回。结果包含新增的 `stdout` 和 `stderr`、累计字节数、`elapsedMs`、
  状态和退出信息。每个输出流默认保留最近 65536 个未读字节。可通过
  `stdoutTruncated` 和 `stderrTruncated` 判断是否丢失数据。在提供兼容 `ps` 的
  Linux 宿主上，查询运行中的任务还可能返回同一进程会话中存活进程的驻留内存总量
  `residentBytes` 和累计 CPU 时间之和 `cpuSeconds`。
- `stop` 接受 `jobId`，请求终止进程树并等待结果。触发启动时传入的取消信号或
  任务超时也会停止任务。取消单次查询只会中断本次等待。如果状态为 `unconfirmed`，
  重试前应检查是否仍有进程存活。

每个工具实例在内存中最多保留 4 个活动任务和 16 条记录。启动新任务时可能淘汰
较早的已完成记录。任务仅属于一次 Run，无法从 Session 历史中恢复。Run 结束、
让出执行权或失败时，宿主必须等待 `closeRun(runId)` 完成。关闭执行环境前，
还须等待工具的 `close()` 完成。无法确认进程已终止时，清理操作会抛出
`CODING_EXECUTION_TERMINATION_FAILED`。MaybeCode 自动执行上述清理。

### `@sortedyuan/lsp-tools`

`openLanguageServerManager` 管理显式启用的 TypeScript/JavaScript、Python、Rust、Go
及自定义语言 stdio 服务器。`createLspTools` 提供十个只读查询（诊断、定义、引用、hover、
文档符号、工作区符号、实现跳转、代码操作、调用层级和格式化预览）和 `lsp_rename`。
`createRenamePreview` 准备审批数据。引用和重命名附带文本完备性交叉校验告警，管理器支持
带防过期与语义去重的可选延迟诊断（`takeDeferredDiagnostics`）。管理器负责进程关闭、
文档同步、诊断和持久化重命名恢复；关闭执行环境前需要关闭管理器。
参阅 [package README](../../../packages/tools/lsp/README.zh-CN.md)。

编码宿主可以将 `manager.fileFeedback` 传入 coding-tools 的 edit/write 选项，
工具在写入后返回可选的 `diagnostics`。`WorkspaceFileGuard.runMany` 保护多个文件的修改；
`atomicWriteText` 和 `createTextChangePreview` 是公开辅助函数。
执行环境提供 `cachePath`、`toEnvironmentPath`、`toHostPath`，以及支持
`stdin: "pipe"` 的 `spawn`；打开环境时接受 `cacheDirectory`。

宿主网页搜索使用 coding-tools 导出的 `createWebSearchTool`、
`createDeepSeekSearchBackend`、`createZhipuSearchBackend`，需要单独注册这些工具。
Providers 从根入口和 `/kimi` 导出 `createKimiFormulaTools`，
通过原始 `ToolCall.rawInput` 调用 Formula。
参阅[搜索与 LSP 配置](configuration.md#maybecode-搜索与语言服务器)。

### `@sortedyuan/may/session/tools`

有界、只读 `session_history` 工具查询持久化 Session 历史。
`AgentApplication` 可以自动安装，底层宿主也可以直接构造。

### `@sortedyuan/media`

`imageAttachment()` 生成附件 metadata。`displayParts()` 投影文本和图片，并省略
reasoning 内容。`inspectImage()` 校验 PNG、JPEG、WebP、GIF 和 AVIF，限制为
32 MiB 和 4000 万输入像素。`readEmbeddedImage` 校验 base64 内容和 MIME 一致性；
URL 和 file-ID 来源的字节需要宿主提供 `MediaReader`。

`FileMediaStore` 校验并保存图片、验证已保存文件，默认使用 `readEmbeddedImage`。
`imagePng()` 将已校验图片转换为 PNG。终端、Web UI 和渠道集成见
[图片回复](../guides/images.md)。

## UI

### `@sortedyuan/tui`

终端组件和 Agent 感知投影使用以下导入路径：

| 导出                             | 用途                                                     |
| -------------------------------- | -------------------------------------------------------- |
| `@sortedyuan/tui`                | 组件、renderer、editor、focus、scroll 和 terminal driver |
| `@sortedyuan/tui/node-terminal`  | 面向行的 Node terminal adapter                           |
| `@sortedyuan/tui/transcript`     | Session/live-event transcript store 和 retained view     |
| `@sortedyuan/tui/tool-renderers` | 实例级工具呈现 renderer                                  |
| `@sortedyuan/tui/slash-commands` | 命令解析和补全状态                                       |
| `@sortedyuan/tui/list-selection` | 带过滤的列表和选择器状态                                 |

`@sortedyuan/tui/node-terminal` 的 `createNodeTerminal()` 返回 `TerminalIO`。
调用 `question(prompt, { password: true, signal })` 可以读取隐藏输入。输入和输出
都需要连接 TTY。密码问题隔离并恢复输入历史，隐藏输入字符，并拒绝 `suggestions`。
返回字符串为输入值。通过 `signal` 取消输入，完成后等待 `close()`。
Node adapter 等待活动的建议提供函数，并通过 `close()` 传递其错误。
自定义 `TerminalIO.close()` 实现可以返回 `void` 或 `Promise<void>`。
`password` 默认值为 `false`。
在交互终端中，`question(prompt, { onEscape, signal })` 在当前问题接收到 Esc 时
调用 `onEscape`。回调可以取消对应 controller，使问题以 `AbortError` 结束。
普通输入和密码输入都支持该回调；省略时保持 readline 的默认行为。

宿主应用定义产品命令、标签、布局和 controller 调用。`@sortedyuan/tui` 还导出
`InlineRenderer` / `createTuiRenderer`（保留原生滚动缓冲的主屏 DEC 2026 同步输出模式）、
`StreamingMarkdown`（流式尾部修复增量 Markdown）、零依赖语法与行内词级差异高亮、
`PasteFoldManager`、`FileMentionIndex`、`ComposerAttachmentManager`、探索工具分组
（`groupTranscriptItems`）、`Spinner`、`StatusBar` 和 `DEFAULT_LIGHT_THEME`。参阅
[自定义 UI](../guides/custom-ui.md)。

### `@sortedyuan/ui-client` / `@sortedyuan/web-ui`

`@sortedyuan/ui-client` 导出与 UI 无关的 client 协议（含可选 `UiContextUsage.estimatedCostUsd`、
`UiImageAttachmentInput` 和审批拒绝 `feedback`）。`/application`、`/reading`、`/projection`
和 `/server`（含 `SseEventFeed`）子路径提供 application adapter、阅读状态、投影和 server 支持。
`@sortedyuan/web-ui` 提供完整 GFM 与语法高亮、并排差异与行内评论、探索工具分组、图片附件、
`@` 文件补全、客户端会话导出和 Web Locks 通知去重的浏览器 workbench 组件，`/styles.css` 和
`/assets` 导出样式与资源支持。
`UiClient.disconnect()` 和 `mountWebUI()` 返回的清理函数返回 `Promise<void>`。
释放客户端或视图之前，需要等待这些方法。独立的 transcript reader、inspector、
workspace UI 和 navigation 的 `dispose()` 方法也返回 Promise。界面清理等待
已接受的 UI 工作及自定义 navigation 清理；navigation 清理回调可以返回 `void`
或 `Promise<void>`。
产品 adapter 保留各自的 Session/task 语义。参阅
[Web UI 指南](../guides/web-ui.md)、
[UI client README](../../../packages/ui/client/README.md)和
[Web UI README](../../../packages/ui/web/README.md)。

### `@sortedyuan/tui/keybindings`

将特定 context 的按键序列映射为语义化 UI action。宿主管理终端渲染和产品命令。

## 参考产品

MaybeCode 包含在 [15 个包的发布清单](../../../scripts/release-packages.json)中。
MaybeClaw、CLI 和 Eval CLI 保持 workspace 私有包。验证与发布步骤见
[发布指南](../guides/npm-release.md)。

| Package                 | 用途                                                            | 指南                                |
| ----------------------- | --------------------------------------------------------------- | ----------------------------------- |
| `@sortedyuan/maybecode` | 编码 Agent、终端/Web UI 宿主、子 Agent 委派和经过审查的团队流程 | [MaybeCode](../guides/maybecode.md) |
| `@sortedyuan/maybeclaw` | 管理持久化对话、Agent adapter、事件路由和渠道投递的 Gateway     | [MaybeClaw](../guides/maybeclaw.md) |
| `@sortedyuan/cli`       | 展示直接使用 Core 的小型应用                                    | [快速开始](../getting-started.md)   |
| `@sortedyuan/eval-cli`  | 可信 suite 评估命令、报告、恢复和比较                           | [评估](../guides/eval.md)           |

MaybeCode 团队使用本地 Agent，默认只读。Coding mode 修改私有副本，宿主审查
并将补丁应用到源文件。配置的检查需要独立授权，以宿主进程权限执行。参阅
[团队编码](../guides/maybecode-team-coding.md)。

MaybeClaw 的 `AgentGateway` 组合 `PluginHost`、Agent adapter、coordination 和
delivery service。CLI、经过鉴权的 Web UI/control API 和飞书/Telegram adapter
操作持久化 Gateway conversation。私有 `@sortedyuan/maybeclaw/rpc` 导出提供 RPC
宿主集成。

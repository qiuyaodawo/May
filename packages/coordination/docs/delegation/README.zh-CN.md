# @sortedyuan/coordination/delegation

`createWorkspaceFilesPlugin({ workspace, defaultTools? })` 提供
`workspaceFilesService`，根据选项注册默认编码工具。共享文件守卫串行执行文件访问，
检查子任务的文件范围，要求子任务修改已有文件前完成读取，并检测其他进程的修改。

`createDelegationPlugin(options)` 声明文件服务、Application 执行、历史、状态、model、store、permission
和组合服务的依赖，提供 `delegationService`。在 `application.created` 完成后，
`get()` 返回实际 `SubagentHost`。Setup 注册请求预算的模型包装、动态委派工具与
指令；created Hook 恢复请求记录并初始化 coordination，关闭时取消活动子任务。

使用 `dataDirectory` 指定协调请求的存储目录。默认使用 Session store 的上级目录，
内存 store 默认使用 `~/.may`。宿主可以通过 `closingMessage`、`recoveryHint` 和
`agentName` 设置取消说明、恢复提示和子 Agent 的追踪名称。重新打开请求时，
`version` 应与协调存储中已有的版本一致。

`beforeToolExecute(execution)` 传递给每个子应用，在工具权限批准后、执行前运行，
让主 Agent 和子 Agent 共享请求准备过程及其失败状态。

委派指令使用 `order: 20`，仅在 `delegate_tasks` 可用期间提供。工具描述说明完整任务
说明、唯一 ID、依赖处理和主 Agent 恢复执行的流程；动态指导提供共享 workspace
规则、角色权限和请求限制。子任务指令提供文件范围以及最终报告需要的证据和验证结果。

默认的 `adaptive` 提示覆盖独立执行、并行分工、分阶段执行和预算权衡。设置
`guidance: "baseline"` 可省略这些建议。内置 worker 允许同级消息，自定义角色
需双方设置 `messaging: true`。在同一张图中，`canMessageSibling` 检查父任务 ID
和角色授权，`siblingInstructions` 列出可通信的任务 ID 和角色。没有同伴能回复时，
等待中的任务可以在未收到消息的情况下唤醒。

宿主可以通过以下可选指令 callbacks 提供当前子任务上下文：

- `instructionsSource()` 在每个子 Session 打开时提供基础指令；默认内容使用
  `instructions`。
- `projectInstructionsSource()` 在每次指令快照中提供当前 workspace 根目录的项目规则。
- `prepareInstructions()` 在接受输入及每个子 Run 开始之前刷新指令数据。
- `permissionModeSource()` 在生成子任务环境时提供当前权限模式。

子任务指令贡献按环境（`-80`）、项目规则（`-60`）、工具指导（`-40`）、Skills（`0`）、
任务要求（`20`）、可选同级通信说明（`30`）和上下文连续性（`60`）排序。环境字段提供子 Agent 角色、父任务和
Session 来源。

每个子 Agent 保留独立 Session、Run 身份、权限、Context、角色限制及共享请求账本。
带版本的插件状态保存请求索引，同时保留 `may.subagents` 历史记录。被中断的操作
需要核对结果，恢复时不会自动重复执行。Package 同时导出 `SubagentHost`、配置、
预算、文件、指令和请求类型，以及 `host`、`configuration`、`budget`、`files`、
`instructions`、`types` subpath。

默认 Context 预算根据活动 Model 的 limits 计算。显式 `contextBudget` 优先，
角色指定的模型保留各自配置的限制与 Context 预算。
提供 `goalsService` 时，默认模型和角色指定的子模型共同遵守 Goal 的 token 计量、
预算检查和取消信号。子任务的 Context 保留各自的任务指令。

Application 提供 `mcpService` 时，delegation 声明这项可选依赖，并在每次子 Run
开始时读取连接池的当前工具目录。子工具调用保留自己的 Session 身份、权限和请求预算。

参见 [English version](README.md)。

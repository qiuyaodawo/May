# 多 Agent 任务的共享资源

[English](../../en/guides/coordination-resources.md) | **简体中文**

[协作任务图](coordination.md)需要统一的模型额度、显式结果文件或独立任务目录时，
可以使用共享资源。宿主打开并管理资源，Agent 的工具访问仍然遵循已配置权限。

以下 TypeScript 片段展示 `@sortedyuan/coordination` 的宿主组合方式，要求已经配置
provider `Model`、任务图 ID 和任务工具根目录之外的绝对资源目录。
启动任务图之前，将资源接入 Agent definition；运行时停止后再关闭资源。

## 共享模型预算

1. 为整个任务图设置调用和 token 上限，计算后续轮次及重新尝试需要的额度。
   价格配置必须符合选定 provider 的实际价格。
2. 打开统一账本，在每个参与模型的实际请求位置加入预算包装。以下片段要求
   `providerModel`、`budgetDirectory` 和 `coordinationId` 由可信宿主提供：

```ts
import { FileSharedBudget } from "@sortedyuan/coordination";

const budget = await FileSharedBudget.open(budgetDirectory, coordinationId, {
  maxModelCalls: 32,
  maxTotalTokens: 262_144,
  // 可选费用统计，必须明确指定当前 provider/model 的价格。
  maxCostUsd: 2,
  tokenPrices: { inputUsdPerMillion: 1, outputUsdPerMillion: 4 },
});
const meteredModel = budget.wrapModel(providerModel, {
  reservation: { totalTokens: 32_768, costUsd: 0.15 },
});
// 团队的 Agent definition 使用 meteredModel；所有 Run 停止后读取总计并关闭。
console.log(await budget.totals());
await budget.close();
```

3. 通过 `totals()` 和 `snapshot()` 检查已结算、估算和未知调用。
   新请求被阻止时，核查 provider 凭据并核对相应调用，随后才允许继续工作。

`providerModel`、`budgetDirectory` 和 `coordinationId` 由可信宿主传入。
示例价格仅用于说明，不代表当前 provider 定价。预留值是宿主选择的用量上界估计，
需要另外配置 provider token 上限。应单独配置 provider 输出上限，并按最大预期
输入加输出设置预留值。不同 provider/价格需使用独立账本，或由宿主适配器统一正确
计费；一个账本只使用一份固定价格表。

`FileSharedBudget` 要求指定 `maxModelCalls`。正安全整数表示调用次数上限，
`null` 表示关闭次数限制。每次尝试仍会生成调用记录。本地账本最多存储 10,000 条
调用记录，另有字节限制。记录数达到存储上限后，账本以 `SHARED_BUDGET_STORAGE_FULL`
拒绝新的尝试。token、费用和单个 Run 的限制仍然生效。

设置 `maxCostUsd` 后，每次预留都必须提供大于零的 `costUsd`。若需为其他任务
保留额度，在本次预留中设置 `retainModelCalls`、`retainTokens` 或 `retainCostUsd`。
账本在同一笔事务中检查保留额度并为本次调用预留用量。保留额度不计入已用总量。
为其他任务保留正数的 token 或美元额度时，必须设置对应的上限。

每次请求模型前，包装器持久化预留一次调用及指定 token/费用容量。并发请求不能
重复占用同一份剩余额度。完成后按 provider 返回用量结算并释放未使用部分，
**随后**才向 Agent 工具步骤暴露 `response.completed`。调用身份使用 May 的稳定
`modelCallId`；已预留的 id 不会自动重放。

包装器透传可选的 `Model.preflight()`，方法的接收对象保持为原 Model。执行验证不预留
预算额度；预算预留仍在开始 provider 请求的 `stream()` 内完成。子 Agent 请求预算的
包装器使用相同规则。两个包装器通过 getter 读取模型信息，能力发现与刷新之后，
能力版本、配置和限制会立即更新，无需重新创建预算包装。

- 必须在**物理 provider 请求边界**计费，即位于重试包装器内部，或关闭隐藏重试。
  外层包装器无法统计内部不透明的多次请求。同一调用身份的自动重试会被拒绝，
  不能当成免费请求。
- 不透传 provider 原生上下文压缩能力，因为其隐藏请求及缺失用量会绕过计费。
  若宿主启用另一个摘要模型，也应接入同一账本。
- 用量缺失/无效、流中断、重启后仍未结算的预留都会阻止新请求。
  某项用量设置了上限时，该项实际用量超出预留也会阻止结果进入工具步骤，并阻止后续请求。
- `reconcile(callId, verifiedUsage, evidence)` 仅记录宿主核实后的未知用量或预留
  超额结算，不请求 provider、不恢复工具，也不替代 Session 自身的恢复判断。
  任务失败、yield、handoff 或重试都不会自动退还已经消耗的用量。
- 响应边界检查无法撤回 provider 已发生费用，也不能停止其他已在途请求。
  这些限制负责持久化准入与用量统计；外部实际费用仍取决于 provider 接受的请求。
  宿主需要合理配置预留和 provider 限制。

`snapshot()` 返回调用凭据；`totals()` 包含尚未结算的预留。只有每一次调用都按
provider 上报的 usage 结账时，`totals().usageComplete` 才为 `true`；按预留值计账的
调用在快照中标记为 `estimated`，并使该总计不完整。

无法使用 `wrapModel` 的宿主可以直接计账：发出请求前 `reserveCall(id, reservation)`，
随后 `settleCall(id, usage)` 或 `markCallUnknown(id)`。
`runExternal(id, reservation, operation)` 把这三步包在一次宿主操作外，例如 provider 原生
压缩：结果带 `usage` 时按它结账，没有 usage 时按预留值结账并标记为估计值；操作失败保持
unknown。每个 id 对每次调用必须唯一，已预留的调用不会重放。原有单 Run 预算保持
独立，可进一步限制每次 Run。重开账本时限制和价格必须一致。调用 `close()` 前
先停止活动模型请求；组件不会自动抢占旧锁。

`settleCall(id, usage, preparedCost?)` 接收同一计价流程已经计算并验证的 `UsageCost`，
保存该结果，并且不再次执行自定义计价器。该结果需要符合账本的价格配置与 USD 要求。

已完成的无效响应可以通过 `ModelResponseValidationError` 携带已知 `usage` 和
`responseCompleted: true`。两个预算包装都会结算这些用量一次，并保留响应拒绝结果。
配置价格后，`FileSharedBudget.wrapModel()` 在错误中传递已保存的 `cost`，供外层 Run 计账。
委派包装器 `withRequestBudget()` 将共享费用估算保留在请求账本内，透传完成事件和
校验错误中模型原有的 `cost`。模型未提供该字段时，Run 按自身配置或模型默认费率
独立计费。已经结算的调用保持已结算状态。缺少用量时保持 unknown，
已完成的响应禁止重试。计账同时失败时，错误的 cause 保留响应拒绝与计账失败两个原因。

共享预算支持[运行预算](run-budgets.md)中的版本化 `pricing` 配置。
`FileSharedBudget.open(..., { usagePricer })` 使用与 `RunBudget` 相同的自定义计价
回调，重新打开或检查账本时需要再次提供。每次结算保存 `cost`，包括金额、币种、
估算或 provider 类型、价格版本和完整性。`costComplete` 单独报告费用完整性。
USD 上限要求完整的 USD 计价。若无法按美元结算，账本会先把该次调用标记为
`unknown`，并拒绝新的预留。宿主需要通过 `reconcile()` 提供核实后的用量。
账本具有价格、自定义计价器或 provider 上报金额时，`wrapModel()` 在
`response.completed.cost` 中传递已保存的计价结果，Run 预算和遥测使用同一个结果，
自定义计价器无需再次执行。
`runExternal()` 缺少 provider 用量时使用 token 和费用预留值，并保存不完整的估算。
设置 `maxCostUsd` 后，这类估算会阻止后续调用，直到宿主通过 `reconcile()` 提供核实后的用量。
价格版本改变时需要使用新的账本。

## 不可变产物

打开产物存储时配置具有版本的读取策略。以下片段要求宿主提供
`artifactDirectory` 和 `coordinationId`，任务图中已有 `worker` 和 `manager`。
将 `forTask(taskId).tools()` 绑定到相应任务。示例展示发布和显式读取：

```ts
import { FileArtifactStore } from "@sortedyuan/coordination";

const artifacts = await FileArtifactStore.open(artifactDirectory, coordinationId, {
  policyVersion: "review-team-v1",
  authorizeRead: (requester, artifact) => requester === "manager" && artifact.ownerTaskId === "worker",
});
const workerArtifacts = artifacts.forTask("worker");
const reference = await workerArtifacts.publish("dispatch-1:turn-0:final", {
  name: "analysis.md",
  mimeType: "text/markdown",
  text: "显式任务结果，不包含隐藏推理或凭据。",
});
const result = await artifacts.forTask("manager").read(reference.id);
// 可以在 worker 的 Agent definition 中加入 workerArtifacts.tools()。
await artifacts.close();
```

产物包含有大小限制的 UTF-8 文本及不可变元数据：id、所属任务、名称、MIME 类型、
字节数和 SHA-256。id 与存储路径由宿主生成，名称用于显示。任务可以读取
自己的产物；读取其他任务产物默认拒绝，除非宿主 ACL 返回 `true`。知道 id 不等于授权。

`publish_artifact` 与 `read_artifact` 使用宿主提供的任务绑定，模型不能指定所属任务。
同一个持久化命令只允许用相同内容再次确认。发布先写入并同步不可变 blob，随后
确认日志记录。读取检查大小、文件类型与哈希；被修改的字节或链接会被拒绝。
未完整写入、未被日志引用的 blob 不会被静默覆盖。

默认限制：256 个产物、单个 1 MiB、总计 16 MiB。重开时限制和 ACL 版本必须一致。
`snapshot()` 向宿主返回引用。模型通过任务绑定的工具访问产物，读取仍须通过 ACL。
每个 dispatch/turn 的结果应使用不同命令 id。通过消息或答案显式传递产物 id，
组件不会向所有 Agent 上下文自动注入内容。产物内容仍是不可信任务数据。

## 任务工作区副本

选择互不重叠的源工作区和私有资源目录。以下片段要求已有 `userCheckout`、
`privateTeamDirectory` 和任务定义 `task`。准备副本后绑定文件工具，
任务执行停止后再检查修改：

```ts
import { TaskWorkspaceManager } from "@sortedyuan/coordination";

const workspaces = await TaskWorkspaceManager.open({
  sourceDirectory: userCheckout,
  directory: privateTeamDirectory,
});
const workspace = await workspaces.prepare(task.id);
// 将本任务的文件工具绑定到 workspace.directory。
const changes = await workspaces.changes(task.id);
// 展示 changes 供审查；选定修改由宿主单独应用。
await workspaces.close();
```

管理器先建立过滤后的团队基线，再为每个逻辑任务建立独立的普通文件副本。
即使源目录随后发生改变，所有任务也使用相同初始基线。相同任务的后续 turn、
handoff 和显式重试保留其副本，不自动回滚。用户 checkout 始终不被修改；
没有自动 Git 操作、合并、删除或回写。

重复调用 `prepare(task.id)` 会校验已有任务目录并返回工作区，不追加日志记录。
并发调用按顺序执行。

默认限制：单份快照最多 10,000 个文件、64 MiB，最多 128 个任务副本。默认排除
所有隐藏名称、依赖/构建/缓存/数据目录、常见凭据名称和密钥/证书文件。
`excludeNames` 只能增加排除项，不能移除内置规则。符号链接/junction 和非普通
文件会被跳过。名称过滤仅检查文件名称；交给 Agent 的普通文件仍需要检查敏感信息。
副本不保留可执行权限元数据和依赖，需要构建时由宿主准备相应环境。

`changes()` 返回有数量/大小限制的普通文件新增、修改、删除及哈希，供审阅。
宿主需在其他位置显式审阅并应用选中修改；管理器不提供合并 API。中断的基线或
任务副本保持隔离，不会被静默替换。手动清理前应检查相应私有目录。

文件副本只能隔离文件修改。shell、网络客户端或无限制工具仍可能访问其他路径或
凭据。基线和资源账本应保存在任务工具根目录之外；执行不可信代码时，需要限定
文件工具的访问范围、明确权限，并配置操作系统或容器沙箱。

## 持久化与所有权

按照资源依赖顺序关闭组件：

1. 等待 `runtime.close()`，确认模型调用、工具调用和状态修改已经结束。
2. 读取审查需要的最终用量、产物引用和工作区修改。
3. 等待预算、产物存储和工作区管理器的 `close()`。
4. 根据宿主数据规则保留日志和私有副本。

每个存储都是单写者本地日志，确认前先同步到磁盘。可修复未结束的最后一条 JSONL
记录；完整记录损坏、配置变化和写入结果不确定时停止继续执行。可能仍有活动
持有者时不要删除锁文件。这些组件不实现分布式锁，也不会自动恢复过期锁。
应先关闭协作运行时并等待活动任务结束，再关闭资源存储。

创建和释放每个所有权文件时，使用永久保留的 `<lock-path>.access` 和
`<lock-path>.access.gate` 文件。恢复时保留这些文件，共用目录的全部进程需要一起
升级，操作方法参阅[本地存储维护](custom-storage.md#本地存储维护)。

资源日志通过每个日志旁边永久保留的 `.access` 和 `.access.gate` 文件，协调查询、
追加记录、修复记录和替换检查点。首次创建这些文件需要目录写入权限，后续查询使用只读句柄。升级已有数据或
设置只读监控权限时，按照[日志升级与访问说明](coordination.md#存储边界与检查点)操作。

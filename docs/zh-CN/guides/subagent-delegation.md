# 委派子 Agent 执行任务

[English](../../en/guides/subagent-delegation.md) | **简体中文**

普通 MaybeCode 请求可以将独立工作交给子 Agent。终端界面、Web UI 和无头
控制器默认启用委派。模型在活动 Run 中
可以调用 `delegate_tasks`，按照用户提示委派，也可以自行选择委派。

默认的 `guidance: "adaptive"` 提醒模型自行处理小任务或紧密关联的工作，批量委派
独立任务，检查前置结果后再安排有依赖的工作，并为验证预留额度。模型自主决定
如何分工，不会直接切换 CLI 团队预设。设置 `guidance: "baseline"` 可移除这段
策略建议，保留已配置的工具和使用说明。`guidance` 只影响提示词。是否按可用资源
接收部分任务由 `scheduling.admission` 决定，同级通信权限由角色的 `messaging` 决定。

本指南要求已有[MaybeCode Session 配置](maybecode.md)，介绍请求行为、角色、
文件分工、预算和恢复。可复用实现位于 `@sortedyuan/coordination/delegation`，MaybeCode
将该插件与 `@sortedyuan/coordination` 提供的 `delegate_tasks` 工具组合。

## 请求委派工作

1. 在需要检查的工作区中打开 MaybeCode。
2. 提交包含独立任务、文件分工和证据要求的提示。例如：“分别委派子 Agent
   检查源代码和测试。每项发现引用文件并说明验证缺口，最终回答汇总两份结果。”
3. 执行期间检查任务树、子任务审批和用量，通过 `/delegations` 查看持久状态。
4. 阅读最终回答及子任务结果。失败子任务的状态会进入唤醒数据，由主 Agent 处理。

## 一次请求、多个 Run、一个最终回答

一次用户请求就是一张持久协调图。主 Session 执行根任务。默认情况下，模型调用
`delegate_tasks` 时，工具记录子任务，当前 Run 在下一个完整 Step 结束处让出名额
（`finishReason: "yielded"`），根任务释放并发名额。每个子任务在自己的 Session 中
运行，拥有自己的 Context、Skills 与压缩状态。默认等待全部子任务进入终态之后，主 Session
继续执行新的 Run，把子任务报告作为数据收到上下文里，再生成给用户的回答。

在默认策略下，主 Agent 和子 Agent 调用 `delegate_tasks` 时，宿主先检查整批任务的共享预算。
每个新任务需要一次模型调用，父任务也需要一次调用来继续执行。同一父任务同时提交多批
任务时，只保留一次后续调用。主任务已有的交付预留可以覆盖这次调用。设置
`maxTotalTokens` 时，每次调用按 `reservationTokens` 计算。前台和后台委派都执行检查。

如果调用次数或 token 不足、请求时间已进入交付预留区间，或者共享账本已阻塞，工具分别
返回 `DELEGATION_NO_CALLS`、`DELEGATION_NO_TOKENS`、`DELEGATION_NO_TIME` 或
`DELEGATION_BUDGET_BLOCKED`。该批任务不会创建，也不会使父任务让出执行权。
父任务可以在剩余额度内自行完成工作。

已接收任务的首次调用和父任务的后续调用受到保护，其他并发任务不能抢占这些额度。
这些额度在实际调用前不计入用量。任务终止会释放未使用的额度。排队仍会消耗时间，
实际 token 用量也可能超过预留值。取消、超时和账本阻塞仍可能使任务无法启动。

`controller.submit(...)` 返回的 `MaybeCodeRun` 表示整次请求。
以下片段要求已经打开 `MaybeCodeController`、准备 Session 输入，并由宿主
消费审批事件：

```ts
const run = await controller.submit({ input });
const result = await run.result; // 最终汇总结果
const runs = await run.runs(); // 本请求内每个真实 Run 的身份与结果
console.log(
  run.requestId,
  runs.map((item) => `${item.turn}:${item.runId}`),
);
```

Goal 的 Run 与 steering 的 Run 同样是一次请求，因此宿主启动的每个 Run 都可以委派，
主 Session 不会同时存在两个写入方。

## 配置

角色工具列表接受 `read`、`glob`、`grep`、`shell`、`edit`、`write` 和 `fetch`。
默认 worker 获得这些编码工具；只读集合包含 `read`、`glob` 和 `grep`。角色显式
声明的列表限制其可用工具。子任务继承应用的执行环境和 fetch 配置。shell 和搜索
在配置的宿主或容器环境执行，文件工具访问共享宿主工作区。`fetch` 使用独立的
网络审批和地址检查。MCP server 保持在宿主运行。参阅
[执行配置](../reference/configuration.md)。

在宿主使用的 May 配置中合并 `apps.maybecode.subagents`。下文的
`reviewer.model` 是已配置模型名称，需要替换为配置中存在的名称，并确认模型
支持所选 reasoning effort。以下限制用于展示配置格式，实际默认值见片段之后。

```jsonc
{
  "apps": {
    "maybecode": {
      "subagents": {
        "guidance": "adaptive",
        "roles": {
          "worker": {
            "messaging": true,
            "instructions": "只检查并修改被分配的文件。",
            "tools": ["read", "shell", "edit", "write"],
            "delegateTo": ["worker"],
          },
          "reviewer": {
            "messaging": true,
            "model": "deepseek-v4-flash",
            "reasoningEffort": "high",
            "tools": ["read"],
            "delegateTo": [],
          },
        },
        "defaultRole": "worker",
        "limits": {
          "maxConcurrent": 2,
          "maxTasks": 24,
          "maxDepth": 3,
          "maxTaskTurns": 6,
          "maxDurationMs": 900000,
        },
        "runBudget": { "maxSteps": 24, "maxModelCalls": 24, "maxToolCalls": 48 },
        "maxModelCalls": 128,
        "maxTotalTokens": 200000,
        "reservationTokens": 32768,
        "reserveMainCalls": 2,
        "reserveMainTokens": 65536,
        "reserveMainDurationMs": 60000,
        "background": true,
      },
    },
  },
}
```

`"subagents": false` 或 `{"enabled": false}` 关闭委派：工具不会出现，也不会创建请求。
`worker` 角色默认注册，因此不配置也能委派。没有声明 `model` 的角色继承主会话的模型
与 reasoning effort；声明 `model` 的角色使用自己的模型与 `reasoningEffort`。
角色只能创建自己 `delegateTo` 中列出的角色。

主请求是第 1 层，委派得到的子任务是第 2 层，孙任务是第 3 层；`maxDepth` 拒绝更深的
委派，`maxTasks` 限制一次请求的任务总数，包含主任务。

任务图默认最多并发 2 个任务、总计 24 个任务、深度 3、每个任务 6 轮、每次请求
15 分钟。任务输入限制为 32,768 个 UTF-8 字节，输出限制为 65,536 字节。
子 Run 默认截止时间为 5 分钟。默认省略 `maxTotalTokens`，需要限制请求 token
额度时显式设置该字段。

## 分阶段收集成果

对于能独立完成的工作，或值得比较的多种解法，将以下示例合并到
`apps.maybecode.subagents`。有紧密依赖的步骤留给同一个 Agent。
示例数值用于说明策略。可以通过 `roles.<name>.budget` 为特定角色覆盖
`defaultBudget`。

```json
{
  "maxModelCalls": 180,
  "reserveMainCalls": 12,
  "reserveMainDurationMs": 120000,
  "limits": { "maxDurationMs": 1800000, "maxConcurrent": 3 },
  "runBudget": { "maxSteps": 64, "maxModelCalls": 64, "maxToolCalls": 128, "maxDurationMs": 750000 },
  "defaultBudget": { "softModelCalls": 24, "finalizeMultiplier": 1.5, "warningThresholds": [0.5, 0.25, 0.1] },
  "scheduling": { "admission": "adaptive", "waitPolicy": "batch", "batchWindowMs": 5000, "strategy": "auto" }
}
```

1. 查看 `delegation_status`。对比 `shared`、`main`、`child` 和 `delegation`。
   各项分别扣除相应的预留量，包括父任务唤醒和子任务首次调用。未显示调用次数余额时，
   表示未启用次数限制。还需要检查 `canCall`、活跃任务数和剩余时间。
2. 为每个任务提供独立说明，声明互不重叠的工作区相对写入路径。只读任务使用
   `files: []`。`auto` 提醒模型把相互依赖的推理放在一起。`independent` 强调
   独立交付，`competing` 要求用同一验收标准比较不同方案。显式选择策略后，
   宿主还会检查并行任务中说明和文件范围都相同的重复分工，以及写入范围重叠的情况。
   Shell 访问仍需单独控制。
3. 查看工具回执。默认的 `all-or-none` 整批接收或拒绝。`adaptive` 根据空闲名额、
   剩余预算和同角色的实际用量决定本批规模。选择 `strategy: "auto"` 且没有指定
   准入方式时采用 `adaptive`。只有 `taskIds` 中的任务已创建。重新提交前先查看
   `deferred` 和 `rejected` 中的原因。任务启动前会重新检查资源，结束后释放未用预留。
4. 选择父任务唤醒时机。默认的 `all` 等待全部结果。`any` 在任一任务结束时唤醒。
   `first-success` 等待首个完整成功结果，或所有任务结束。`batch` 从首个任务结束起
   最多再等 `batchWindowMs` 收集其他结果，可设 1–60,000 毫秒，默认 5,000 毫秒。
   子任务可以提交部分成果结束当前阶段。
5. 用 `check_delegated_task` 检查结果。主 Agent 可用 `steer_delegated_task` 指导
   正在运行的子任务，用 `send_message` 在后续轮次传递消息，用 `wait_for_delegated_tasks`
   等待选定的子任务，或用 `cancel_delegated_task` 取消重复工作。父任务结束时会取消
   剩余的前台任务，接手前需核对已经生效的操作。

分阶段交付时，如果父任务取消的子任务正在等待模型响应，子任务会先等待本次请求结算。
只要服务端返回用量，共享账本就能保留这次调用的完整记录。子任务不会再执行该响应
要求的新工具调用。取消整个请求或触及适用的时限时，仍可能中断调用并留下未知用量。

配置软预算或调度策略后即可分阶段交付。子任务会在 Run 开始时看到软预算，
并在剩余比例达到设定值时收到提醒，默认为 50%、25% 和 10%。在本例中，第 24 次
调用起禁止新委派并提醒交付。第 36 次起只允许返回文本或使用 `submit_result`，
该阈值按软预算乘默认倍数 1.5 向上取整。连续三步单独执行相同的读取、搜索或失败操作，
且结果完全相同时，也可能提前进入交付阶段。硬限制始终生效。

单独调用 `submit_result`，传入 1–4,096 个字符的 `summary` 和 `partial: true`
（默认值），即可结束当前阶段。全部完成时设置 `partial: false`，也可直接返回最终文本。
要在同一请求内继续，父任务调用 `continue_delegated_task` 并传入 `taskId` 和 `input`。
宿主会检查直属关系、角色、上次 Session 是否安全让出执行权，以及剩余资源。
子任务保留原身份和 Session，新 Run 重新计算预算，修改已有文件前必须重新读取。
工具影响未知时需要先核实。仅因耗尽硬预算而停止的任务无法直接续跑。

## 查看进度和取消后台任务

子 Agent 可以调用 `report_progress`，用最多 1,024 个字符的 `summary` 更新阶段性发现、
检查结果和文件路径。主 Agent 调用 `delegation_status` 可以查看最新报告、任务状态、
已修改文件以及请求剩余的时间、调用次数和 token 额度。子任务失败或取消且影响已知时，
主 Agent 可以根据唤醒数据中的报告检查相关文件，再决定是否接手。报告需要独立验证。
最近请求索引在请求结束时保存进度。进程中断时，最后一次报告可能尚未写入索引。

`background` 默认为 `false`。按示例启用后，主 Agent 可以在调用 `delegate_tasks` 时
传入 `background: true`，立即取得任务 ID 并继续独立工作。后台子任务不会自动唤醒主 Agent。
并发名额只有一个时，主任务占用该名额期间后台任务只能排队。需要等待结果时使用默认的前台委派。

主 Agent 可以调用 `check_delegated_task` 查看直接子任务的状态和结果，也可以通过
`cancel_delegated_task` 请求取消直接后台子任务及其后代。两个工具都接受 `taskId`。
取消需要遵守权限策略，也不会回滚已生效的操作。看到 `cancelling` 时请等待终态再接手文件。
主 Agent 结束后，整次请求仍会等待后台任务结束或进入需要核实的状态。

## 在同级任务间交换证据

内置 `worker` 默认开启通信。配置 `roles` 会替换内置角色列表，包括名为 `worker`
的自定义角色在内，每个角色都需显式设置 `messaging: true` 才能通信。收发双方
必须有同一个父任务，且双方角色均已开启通信。宿主在派发时列出可通信的任务 ID
和角色。达到 `maxDepth` 后，子任务仍能与同级任务通信。父任务仍通过委派机制
接收最终报告。启用分阶段交付时，父任务还可以向直属子任务发送消息，即使该角色
关闭了同级通信。

例如，请父任务一次分派 `producer` 和 `consumer`，让 `producer` 用 `send_message`
把实际观察到的接口类型发给 `consumer`。如果 `consumer` 完成自己的调查后仍缺少
类型信息，让它调用 `wait_for_messages`。检查两份报告是否给出了实际接口的证据。

消息属于不可信数据。发送只记录消息，不打断正在执行的 Run，也不会重新启动
已结束的任务。等待会释放并发名额并消耗一个新轮次。宿主会为恢复保留一次模型
调用所需的额度。额度不足时，工具会拒绝等待。启用文件范围检查时，等待期间仍保留
原有分工。下一轮收到待收消息，若没有
符合条件的同伴能回复，也可空邮箱唤醒。此时应说明证据缺口并继续执行。避免相互
等待，将委派和消息等待放在不同轮次。严格依赖前置结果时，先完成前置任务再安排
后续工作。详见[任务邮箱](coordination.md)。

## 提示词、任务说明与文件分工

每个子任务说明必须自成一体，列出目标、约束、期望的证据与报告格式。子任务从
这份说明开始执行，看不到父任务的对话历史。父任务把报告视为数据。子任务的 `files` 声明
它可以修改的工作区相对文件：

- 子任务可以读取工作区内的任何文件；
- `write` 与 `edit` 拒绝 `files` 之外的路径；空列表表示不允许修改任何文件，不提供
  `files` 时不限制写入范围；
- 已存在的文件必须由该子任务先读取，读取之后内容发生变化的文件会被当作冲突拒绝；
- `shell` 工具没有这些限制，因此任务说明要明确写出文件分工。

文件锁与版本检查由主任务和同一工作区的全部子任务共享，覆盖本应用提供的文件工具。
本应用之外的进程所做的修改会在下一次操作时被发现，但不会被阻止。

## 额度

子 Run 缺省获得 24 步、24 次模型调用和 48 次工具调用；子 Run 取角色 `runBudget` 与
`apps.maybecode.subagents.runBudget` 中较小的值。主 Run 缺省 32 步，可通过
`apps.maybecode.maxSteps` 调整。ACP 命令的 `--max-steps` 和编程接口的 `maxSteps`
选项可以覆盖该配置，`runBudget` 可以进一步收紧上限。一次请求的主 Run、全部子 Run、Run 内的
摘要调用与 provider 原生压缩调用共享同一本持久账本，默认额度为 128 次模型调用。
每一次真实的 provider 尝试都在发出之前预留额度，因此并发调用、额外的 Step 与 provider 自动
重试都受同一个上限约束。每一次 attempt 各自有一条账本记录：重试包装在下一 attempt 之前发出
`retrying` 事件，账本先把失败的那次尝试记为 unknown，再在下一 attempt 发出之前预留它。
被账本拒绝的 attempt 不会被发出，请求以触发这次重试的 provider 错误结束，错误里同时包含
provider 错误的 name、message、code、该 attempt 的调用身份与账本阻塞的原因。
没有活动请求账本时，`apps.maybecode.retry` 的重试行为保持不变。

token 上限按单次调用的预留值检查：额度不足时在发出之前失败。已经发出的并发调用按真实
usage 结账，因此多个并发调用的超出量会累加；账本阻塞之后，请求在下一次模型调用之前
停止。provider 不上报 usage 时该次调用记为 unknown，效果相同，因此不会跳过用量统计；
该次请求的自动重试也会在发出之前被拒绝，因为失败的那次尝试已经是 unknown。进程异常退出后，
pending 调用在重新打开账本时变成 unknown。Goal 与 steering 的 Run 同样是一次请求，
其调用计入同一本账本。

上报 usage 的原生压缩按真实用量结账。没有 usage 的压缩器按预留值计账并标记为估计值，
此时请求报告中的 token 总计会显示为不完整。token 总计由 provider 用量与估计值组成，
provider 的实际账单仍取决于已经接受的请求。

将 `subagents.maxModelCalls` 设为 `null` 可以取消共享调用次数上限，此时应将
`reserveMainCalls` 保持为零。账本仍记录实际尝试，最多保存 10,000 条记录，
存储空间用完后拒绝新请求。

要限制整个请求的美元费用，设置 `maxCostUsd`、`tokenPrices` 和不超过上限的正数
`reservationCostUsd`。使用 `reserveMainCostUsd` 为主 Agent 预留交付费用。
账本为每次调用预留费用，再按实际用量结算。整批任务无法满足预留要求时返回
`DELEGATION_NO_COST`。启用费用限制时，如果费用未知，账本会阻止后续调用。
已发出的请求仍可能超出预留值。使用费用数据前请检查 `costComplete`。
参阅[共享资源](coordination-resources.md)。

在 `apps.maybecode.subagents` 中为主 Agent 留出完成和验证工作的额度。以下字段默认
均为 `0`，正值必须小于对应请求上限。

- `reserveMainCalls` 和 `reserveMainTokens` 限制子任务的每次预留，包含并发调用与压缩。
  正数 token 预留需要设置 `maxTotalTokens`。示例为主任务保留两次调用和两份单次预留量。
  主任务自身的调用也会消耗这些额度。账本阻塞时，保留的额度同样不可用。
- `reserveMainDurationMs` 从请求剩余时间中扣除指定毫秒数，作为子 Run 的额外时限。
  正值还会为子 Run 清理预留其时限的 10%，最多 10 秒。内置前台 Shell 在审批后按
  剩余时间缩短超时，进入清理时段后不再启动新命令或模型调用。已在执行的操作仍可能
  被硬时限中断，需核实其影响。

子 Agent 为预留交付额度而在模型调用前停止时，Session 会在 `run.failed` 中记录
`DELIVERY_RESERVE_CALLS`、`DELIVERY_RESERVE_TOKENS`、`DELIVERY_RESERVE_COST`
或 `DELIVERY_RESERVE_DURATION`。为兼容已有读取逻辑，持久任务状态仍为 `failed`。
能确认因资源受限停止时，`inspectSessionRunOutcome` 和任务记录会提供 `limitedBy`。
主任务已交付时，仅有子任务受限不会导致整个请求失败。影响未知的操作仍需核实。
[Terminal-Bench 报告](eval.md#用-terminal-bench-运行-maybecode)
把这些停止计为 `limited`。单次 Shell 超时不能决定 Run 的最终状态。

任一预留值为正且没有待处理的服务端工具交互时，主 Agent 和子 Agent 会在最后一条工具
结果后看到请求剩余时间、调用次数和已配置的 token 余额。子 Agent 还会看到本轮剩余步数
与时限，额度紧张时会收到尽快汇报的提示。并发任务可能随时占用这些额度，提示只反映
当时的情况，不会写入 Session 历史。

`DelegationTask.accounting` 按任务汇总多轮调用和压缩，计入待结算的预留值。
用量不完整时 `usageComplete` 为 `false`。只有全部调用都有完整的美元计价时才提供 `costUsd`。

## 审批、取消与恢复

子任务的工具请求使用与主 Session 相同的权限策略：明确拒绝仍然是拒绝，会话授权
不会共享。审批会路由到提出请求的任务，TUI、Web UI 与无头调用方仍然通过
`resolveApproval` 回答。新的用户输入、`cancel` 和 `close` 会停止请求、子任务及其后代。
切换会话或模型需要等待当前请求结束，或者取消当前请求。

明确取消的请求返回 `RunCancelledError`。被中断的模型调用在账本中保留 unknown
用量，请求报告的 `usageComplete` 保持 false。

如果任务停止后仍有无法确认的工具影响，`run.result` 可能抛出
`@sortedyuan/coordination/delegation` 的 `DelegationRecoveryError`。通过错误的
`requestId` 和 `taskIds` 定位记录，检查工具结果及实际文件，再记录核实结论。即使主 Agent
已经生成回答，也不要重放这些任务。记录结论会保留已保存的进度和用量。

进程在请求进行中结束时，持久记录会保留下来。再次启动时该请求被报告为中断，未结束的
任务标记为 recovery-required，并且不会重放任何工具、模型调用或子任务 Run。核对外部
影响之后，可以在协作运行时保持停止的情况下，为排队任务和等待子任务的父任务
记录结束结论：

```text
/delegations
/delegations tools <task-id>
/delegations resolve <task-id> <failed|cancelled> <verified-finding>
```

遗留的写入锁不会被自动接管；确认所有者进程已经结束之后，使用协调锁的恢复命令并
提供完全一致的锁内容。
最近请求索引保留最多 16 次请求。请求结束之后，持久化任务记录和预算记录继续保存在磁盘中。

## 界面

请求和任务的自动状态通知默认关闭。使用 `/delegations notifications on`、`off`
或 `status` 开启、关闭或查询设置，运行期间同样立即生效。设置在当前进程内跨 Session
切换保留。启动时读取 `apps.maybecode.delegationNotifications`，默认值为 `false`，
必须使用 boolean。命令不会修改配置文件。开启之后显示后续状态变化。
通知和 `/delegations` 显示任务状态、父任务 id、文件和 Run id。每个任务优先显示累计模型调用次数、
token 数和可用的美元费用。用量不完整时会标注 `usage incomplete`。旧记录没有累计用量时，
仍显示原有的 token 数。有阶段报告时，任务行会用 `Unverified child progress` 标出最新报告，
并将其整理为一行。请检查报告提及的文件和验证结果，再决定是否采用。
通知自动换行之后保留颜色和缩进，选择复制得到原文，
其中不包含排版添加的空格与换行。

- TUI 与 retained TUI 在开启通知时显示请求和任务状态。子任务工具输出、审批和错误
  独立于这个设置，继续正常显示。
- Web UI 增加“子 Agent”面板，显示任务树、本次请求的用量以及上面的命令；控制台同样
  可以执行 `/delegations`。
- 无头调用方接收 `delegation.started`、`delegation.updated`、`delegation.finished`
  与 `delegation.event` 事件，以及 `listDelegationRequests()`、`getDelegationState()`、
  `delegationToolRecords()` 和 `resolveDelegationRecovery()`。
- `/instructions` 在本次 Run 的委派工具可用时显示与模型收到的协作部分相同的内容，
  包括当前授权的角色和执行限制。

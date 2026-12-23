# 评估 Agent 任务结果

[English](../../en/guides/eval.md) | **简体中文**

使用 `@sortedyuan/eval`，可以让不同模型、提示词、工具、权限或 Context 配置执行相同
任务，并检查实际结果。每次执行分别保存执行状态、验收证据、基础设施状态、
人工协助和资源用量。

本指南面向已经定义验收要求的宿主开发者，从仓库中可以执行的命令案例开始，
随后介绍如何注册真实 Agent 和验收程序。在仓库执行命令时，使用 Node.js 22.16
或更高版本，以及 `package.json` 声明的 pnpm 版本。

## 执行可信 suite

仓库专用 CLI 加载导出 `experiment` 和 `registry` 的 JavaScript 文件。
导入文件会以宿主文件、进程和网络权限执行代码，只能加载可信文件。
内置案例使用实际文件和 Node.js 进程，不需要模型凭据。

1. 在仓库根目录通过 `pnpm install --frozen-lockfile` 安装依赖，执行 `pnpm build`。
2. 验证内置案例配置：

   ```powershell
   pnpm eval validate --suite apps/eval/examples/suite.mjs
   ```

   默认案例保持原配置时，命令输出 `Validated file-artifact`。
   配置验证不启动任务。

3. 执行实验并检查报告：

   ```powershell
   pnpm eval run --suite apps/eval/examples/suite.mjs --output .eval-results
   pnpm eval report --experiment .eval-results/file-artifact
   ```

   该实验计划执行两次，写入包含大写消息的 `result.json`，随后独立检查文件。
   检查两次执行的执行状态、验收状态和基础设施状态。执行 ID 和耗时会变化。
   实验目录保存 `report.json` 和 `report.md`。

4. 保留报告和证据供审查。新执行不能复用已有实验 ID，重复案例时将
   `MAY_EVAL_EXAMPLE_ID` 设置为新的 ID。继续中断实验时，使用
   [重启流程](#重启与重新执行)。

`--output` 指定存储根目录，每个实验使用以实验 ID 命名的目录。存储根目录
必须位于候选工作区之外。执行或验收失败时仍然保存报告，CLI 返回非零状态。
SIGINT 和 SIGTERM 请求取消，并保留已经开始的执行记录。

内置 file-artifact 案例通过真实命令写入和检查文件，验证评估生命周期及 CLI。
评估 Agent 完成任务的能力时，通过 Application 或 Coordination 适配器接入
宿主配置的模型和权限策略。

[五组协作对照实验](../../../apps/eval/examples/README.zh-CN.md)将单 Agent 与
委派指导和同级通信的四种组合进行比较。先运行离线测试。真实实验调用已配置
的模型并消耗 provider 额度。

宿主可以通过以下函数运行已经注册的实验，参数包括 `EvalExperiment`、匹配的
`EvalRegistry`、宿主管理的存储目录和取消信号：

```ts
import { EvalRunner, type EvalExperiment, type EvalRegistry } from "@sortedyuan/eval";
import { FileEvalStore } from "@sortedyuan/eval/file-store";

export async function evaluateExperiment(
  experiment: EvalExperiment,
  registry: EvalRegistry,
  directory: string,
  signal: AbortSignal,
) {
  const runner = new EvalRunner({
    registry,
    store: new FileEvalStore({ directory }),
    signal,
    onTrial: (state) => console.log(state.trial.id, state.taskVerdict),
  });
  runner.validate(experiment);
  return await runner.run(experiment);
}
```

## 案例、配置与 registry

`EvalCase` 定义案例，包含 `id`、`version`、`description`、`input`、
`environment`、`evaluators` 和 `limits`。组件引用包含 `id`、`version` 和可选
JSON `options`。至少一个验收程序必须设置 `required`。
`requiredCapabilities` 声明需要的环境能力；`evaluateAfterLimit` 允许达到
执行限制后，在确认执行已经终止的情况下继续验收。

`EvalVariant` 定义待评估配置，包含执行组件和 JSON `configuration` 快照，
可以设置 `runBudget` 和人工协助标记 `assisted`。凭据保存在宿主配置中，
快照保存配置引用、模型名称、提示词版本和工具版本。

`EvalExperiment` 定义实验 ID、案例、待评估配置、重复次数、并发数量、`seed`
和证据规则。`EvalRegistry` 保存显式注册的环境、执行和验收组件。
执行前核查组件的准确版本、预算、超时、ID、必需验收程序及环境能力。

使用 `registerEnvironment()`、`registerExecution()` 和 `registerEvaluator()`
注册组件。宿主回调及其引用的配置属于可信代码。影响行为的设置保存在组件
`options` 或配置快照中，行为变化时更新组件版本。

执行前保存完整计划和配置指纹。每个 `case × variant × repetition` 组合
获得独立的 trial ID。`seed` 决定不同配置交错执行的顺序，provider 的随机行为
由其自身配置决定。

## 环境生命周期

`EvalEnvironmentAdapter.prepare()` 创建独立资源并返回 `PreparedEnvironment`。
`executionTarget` 提供候选执行需要的资源。全部 Agent 工作终止后，`freeze()`
返回固定的 `EvaluationTarget`。`dispose()` 清理环境拥有的资源，并允许重复调用。
重启恢复使用环境提供的可选 `recover()`。

环境能力包括 `independentResources`、`filesystemIsolation`、`processIsolation`、
`networkIsolation`、`credentialIsolation` 和可选 `protectedEvaluationResources`。
本地目录副本提供独立文件，执行进程仍具有宿主权限，可以访问验收代码、答案和
凭据。需要限制这些访问的案例必须声明相应能力，并使用宿主提供的隔离环境。
宿主负责能力声明，通过环境安装和隔离测试核查实际行为。

验收程序、预期答案、存储文件和评分凭据保存在候选工作区之外。服务需要独立
数据库、命名空间或账户。没有独立资源的环境拒绝并发执行，进程、网络和凭据
访问限制由环境负责。

`createLocalDirectoryEnvironment({ sourceDirectory, rootDirectory, id?, version?,
maxFiles?, maxBytes?, excludeNames? })` 创建内置目录适配器。每个快照默认最多
10,000 个文件、67,108,864 字节。按文件名称排除 `.git`、`node_modules`、`.env`、
`.env.*` 和 `.eval-results`，宿主可以增加项目需要的排除项。基线和固定快照
继续保留供后续验收，清理时删除活动的候选目录。宿主管理快照及记录的保留时间。

## 执行与取消

每个 trial 按 `prepare → execute → freeze → evaluate → cleanup` 顺序执行。
各阶段记录开始、结束、耗时和结果，在阶段转换前保存记录。每个阶段具有独立
超时，执行阶段还接收 `RunBudget`。

执行适配器创建具有 `execute()`、`cancel()` 和 `close()` 的 `EvalExecution`，
必须报告 `terminationConfirmed`。超时或取消时，评估组件请求终止、等待确认
并保存证据。无法确认时记录 `termination-unconfirmed`，阻止可能修改仍被
Agent 使用的资源的验收。清理错误与原始错误分别保留。

进行中的固定快照和验收操作必须结束后，才能清理环境。验收程序无法确认终止
时保留环境并停止后续验收，等待超过清理限制后，资源继续供宿主检查。

`createCommandExecutionAdapter({ id, version, command, confirmTermination?,
validate? })` 使用明确的可执行文件、参数数组和绝对工作目录。
`confirmTermination({ context, command, outcome, signal })` 由宿主核查任务
启动的全部进程是否已经终止。`processTerminationConfirmed` 只说明直接启动的
进程已经终止，正常退出后仍可能存在后代进程。未提供核查回调时，结果包含
`terminationConfirmed: false`，并保留活动目录供宿主检查。

`createNodeCommandExecutionAdapter({ id, version, command, validate? })` 执行
可信 Node.js 程序。`command` 返回绝对 `script` 和 `cwd`，以及可选 `args`、
`env` 和 `maxOutputBytes`。组件启用 Node 的 `--permission` 模式，允许读取
脚本和工作目录、写入工作目录，禁止子进程、worker、native addon 和 WASI，
并拒绝覆盖 `NODE_OPTIONS` 和 `NODE_PATH`。受控程序进程终止后可以确认执行
终止。该模式用于可信代码，强制进程和凭据隔离仍需要相应环境能力。

Application 适配器消费事件并保存 Session、Run ID；Coordination 适配器等待
任务图并保存协作及节点 ID。`yielded`、等待和恢复状态需要宿主明确处理。
权限由宿主提供，固定策略审批和真实人工审批都会记录。交互入口不可用时以
明确结果终止，人工审批等待时间单独计量。

`@sortedyuan/eval/application` 导出
`createApplicationExecutionAdapter({ version, open, input?, approvals?,
continueAfterYield?, maxContinuations? })`。`open({ context, tracer, budget })`
返回新的 `AgentApplication`。向 Application 提供 `tracer`，模型使用
`budget.wrapModel(realModel)`，工具使用 `budget.wrapTools(realTools)` 或
`budget.wrapToolExecutor(realExecutor)`。预算覆盖全部输入及继续执行。
未提供自定义 `input()` 映射时，案例消息必须全部具有 `role: "user"`。
默认最多继续执行 32 次。输出通过 `text` 保存最终文本，通过 `json` 数组保存
结构化数据，没有对应内容时省略字段。

`@sortedyuan/eval/coordination` 导出
`createCoordinationExecutionAdapter({ version, create, outputTaskId?, approvals? })`。
`create({ context, tracer, budget })` 创建新的 `CoordinationRuntime`，所有模型
及工具都使用同一个预算包装，限制覆盖完整任务图。未绑定预算时拒绝执行。
`outputTaskId` 指定返回最终文本的任务，省略时返回全部任务 ID、状态和最终文本。

审批处理器提供 `decide(request, signal)`。人工决定使用 `assisted: true`，
固定宿主策略记为自动执行。待评估配置可以显式设置 `assisted: true`，记录
到人工介入时报告也会标记人工协助。适配器处理审批及计量等待时间，遥测证据
保存请求和 Session ID、请求及决定时间、决定和状态，省略工具输入。

## 重启与重新执行

使用原始文件和实验目录恢复内置案例：

```powershell
pnpm eval resume --suite apps/eval/examples/suite.mjs --experiment .eval-results/file-artifact
```

创建实验时设置了 `MAY_EVAL_EXAMPLE_ID`，恢复时保持相同值。

`resume()` 保留已经完成的 trial，只启动尚未开始的 trial。已经开始却没有最终
状态的记录标记为 `interrupted`。执行已经开始时，执行适配器的可选 `recover()`
必须确认执行已经终止，随后环境的 `recover()` 才能清理资源。无法确认时记录
`termination-unconfirmed`，并保留目录。尚未开始的 trial 使用独立资源。
注册表版本和实验指纹必须符合已经接受的计划。

实验包含内容处理回调时，向 `resume(experimentId, experiment)`、
`retry(experimentId, trialId, experiment)` 和
`evaluateTrial(experimentId, trialId, evaluatorId, experiment)` 传入原始可信实验。
人工评分使用 `grade(experimentId, trialId, evaluatorId, result, experiment)`
恢复相同回调，CLI 通过 `--suite` 提供原实验，`grade` 同样支持该参数。
回调的 ID 和版本会保存，缺少所需回调时拒绝继续执行。

显式 `retry()` 创建新的 trial，通过 `retryOf` 关联原始记录，保留原始结果。
任务不会自动重新执行。provider 按照配置策略重试，计量包含每次请求尝试。
存储损坏或格式版本不兼容时立即产生错误。

## 验收与评分

`EvalEvaluator` 接收固定目标、执行结果、案例、配置、`options`、证据写入接口
及事件接口，返回结果、检查、可选分数和证据引用。内置验收支持命令、JSON
Schema、文件修改及组合检查。命令明确可执行文件、参数、工作目录和超时，
文件检查验证允许修改的范围和内容要求。成熟文件格式使用对应第三方库读取。

内置创建函数包括：

- `createCommandEvaluator({ id, version, command, confirmTermination?, expectedExitCode?, validate? })`
- `createNodeCommandEvaluator({ id, version, command, expectedExitCode?, validate? })`
- `createJsonSchemaEvaluator({ schema, read?, id?, version? })`
- `createFileChangesEvaluator({ allowedPaths, requirements?, id?, version? })`
- `createCompositeEvaluator({ id, version, evaluators })`
- `createHumanEvaluator(id?, version?)`

Schema 检查默认读取 `execution.output`，`read()` 可以提供其他数据。文件要求
支持存在状态、准确文本、包含文本和 SHA-256，检查固定快照。允许路径是准确的
规范化相对路径，组合检查按照注册顺序执行。

通用命令验收与通用执行适配器具有相同的全部进程终止确认要求，缺少确认时
记录 `termination-unconfirmed`，验收为 `inconclusive`。Node 验收使用相同的
Node permission 模式及绝对脚本和工作目录配置。

文件检查重新计算固定目录的完整清单，比较路径、字节数和 SHA-256，随后检查
内容要求。快照改变时拒绝验收。`readEvaluationFile()` 要求规范化相对路径和
固定目录内的普通文件，拒绝符号链接，并在读取前后检查字节限制。默认最多
1,048,576 字节，宿主可以显式提供其他正数限制。

必需结果决定 `taskVerdict`：任一必需检查失败得到 `failed`，全部通过得到
`passed`，其他情况为 `inconclusive`。可选检查保留证据和分数，不改变这个
结果。案例可以将分数阈值加入验收要求。

人工审核返回 `awaiting-review`，后续评分增加验收修订并保留早期修订。
使用 JSON `EvaluationResult` 提交评分：

```powershell
pnpm eval grade --experiment .eval-results/file-artifact --trial <trialId> --evaluator <evaluatorId> --result ./review-result.json
```

实验声明自定义内容处理回调时增加 `--suite ./suite.mjs`。

`createModelEvaluator({ version, modelId, promptVersion, rules, model, runBudget,
input?, responseFormat?, scoreThresholds?, id? })` 调用真实 May 模型评分。宿主
提供模型和规则，组件保存模型 ID、提示词版本、规则、schema、原始结果和证据，
候选内容作为待评分数据。分数范围为零至一，无效输出、检查结果不一致或请求
失败产生 `inconclusive`。候选 Agent 和评分模型分别计量。

`scoreThresholds` 可以在注册的验收程序或案例引用 `options` 中声明，范围为
`[0, 1]`。所需分数缺失时为 `inconclusive`，低于阈值时相应检查为 `failed`，
未声明阈值的分数不自动参与判定。

## 结果与指标

每个 trial 分别保存 `executionStatus`、`taskVerdict` 和 `infrastructureStatus`。
达到限制后的结果仍可能通过验收，执行状态继续保存 `limited`。基础设施错误
保留失败阶段和错误代码，原因未知时保存 `unknown`。

组件记录耗时、审批等待、模型调用、provider 请求尝试、重试等待、工具调用及
错误、Context 压缩、人工介入、token 和费用。稳定事件 ID 防止重复计量，用量
或价格缺失时保存原因。`UsageCost` 包含完整性和宿主提供的价格版本，评分模型
具有独立指标总计。

Application 和 Coordination 适配器传递 Core 遥测关联信息，连接 trial 证据与
Session、Run、协作和 trace ID。评分修订可以转换为 Observability
`TaskAssessment`，`EvalStore` 保存实验的持久记录。`DiagnosticsStore` 提供
关联查询，并管理自己的保留限制。

## 证据与存储

`FileEvalStore({ directory })` 保存具有版本的 JSON 计划、trial 状态、JSONL
事件和证据文件。每个实验通过 `writer.lock` 的操作系统文件锁限定一个写入者，
进程终止后由操作系统释放锁。状态通过原子替换更新，读写均验证 ID 和 schema。
进程使用实验期间，保留文件锁。

每个 JSON 记录旁边的 `.access` 和 `.access.gate` 文件协调不同进程的读取、
计划初次创建与原子替换，获取访问锁最多等待 30 秒。首次访问需要有目录写入
权限才能创建这两个文件。进程使用 store 期间需保留这些文件。升级已有 store 时，
停止读取和写入进程，统一更新版本，并使用目录写入权限初始化访问文件。已有
JSON 文件保持同一格式。

默认事件仅保存允许的计量及 ID 字段。内容保存需要 `retainContent: true`。
宿主 `redact` 在持久化前处理项目敏感内容，也处理输出、错误信息、验收信息
和证据标签。凭据保存在输入、组件 `options` 和配置快照之外，宿主负责明文
记录的访问控制、备份、保留和删除。

存储限制：

| 对象                  | 默认或固定上限             |
| --------------------- | -------------------------- |
| 计划和状态记录        | 每份 32 MiB                |
| 遥测事件              | 每项 64 KiB                |
| 单个 trial 的事件文件 | 20,000 项或 16 MiB         |
| 内存中的单个指标范围  | 10,000 项独立事件          |
| 单项证据              | 默认 65,536 字节           |
| 单个 trial 的证据     | 默认 1,048,576 字节、64 项 |

达到限制后以明确错误终止工作。完整输出只在 `retainContent: true` 时保存，
受内容处理和证据大小限制。

自定义 `redact` 要求证据规则包含 `redactorId` 和 `redactorVersion`，两项字段
保存并参与版本比较，回调由可信宿主保管，重启后必须提供相同回调。

ID 使用 1–128 个字母、数字、`.`、`_` 或 `-`，以字母或数字开头。JSON 数据
必须能够完整保存，数值有限，嵌套最多 32 层。执行前拒绝名称表明凭据的配置
字段，文本中的项目凭据仍需要宿主清除。

## 报告与比较门槛

成功率分母包含全部计划 trial。成功要求执行正常完成、必需验收通过及基础
设施处理成功。报告保留尚未开始、失败、取消、达到限制、中断、无法判定和
等待审核的记录，人工协助与自动执行的配置分别统计。

比较要求案例、环境和验收版本及指纹匹配，包含全部重复执行、各案例变化、
指标覆盖率、时间和费用分布。时间及费用使用相同案例集合，缺失指标保留
不完整标记。

```powershell
pnpm eval compare --baseline .eval-results/baseline --candidate .eval-results/candidate
pnpm eval compare --baseline .eval-results/baseline --candidate .eval-results/candidate --thresholds ./thresholds.json
```

门槛文件声明最低成功率、允许出现退步的案例和费用限制。未通过时返回非零
状态并保留比较报告。将以下 JSON 保存为 `thresholds.json`：

```json
{
  "minimumSuccessRate": 0.9,
  "allowedRegressedCases": [],
  "maxCostIncreaseRatio": 0.1
}
```

`minimumSuccessRate` 范围为 `[0, 1]`，空的 `allowedRegressedCases` 禁止所有
案例退步，省略时不配置这项门槛。费用比例 `0.1` 允许增加 10%，要求完整计量
和相同币种。没有门槛文件时检查兼容性并报告变化。实验包含多个配置时使用
`--baseline-variant` 和 `--candidate-variant`。未提供计量信息的外部命令将
模型消耗记为未知，无法满足完整费用比较门槛。

## 包范围与验证

公共 package 为 `@sortedyuan/eval`，`@sortedyuan/eval-cli` 和可执行案例保持 private。
运行时依赖包含 Core、Application、Coordination、Observability、Permissions，
以及 schema 验证和进程取消使用的第三方库。打包安装检查覆盖仓库之外的使用。

```powershell
pnpm --filter @sortedyuan/eval test
pnpm --filter @sortedyuan/eval-cli test
pnpm test:package:eval
pnpm test:integration:eval
pnpm docs:check
```

离线测试使用实际文件、进程、环境准备和命令验收，覆盖生命周期及验收行为。
模型成功率、强制隔离和性能结论需要对应真实环境证据。

`test:integration:eval` 通过 `loadMayConfig()` 读取宿主配置，使用配置的
provider 和模型执行真实单 Agent、任务图、模型评分、权限处理和预算检查。
命令需要 provider 访问，会消耗模型额度，保存模型、用量和验收证据。
记录位于被忽略的 `.test-output/eval-agent/run-*`，说明本次配置的任务及模型。

## 用 Terminal-Bench 运行 MaybeCode

[仓库评测脚本](../../../benchmarks/terminal-bench/run.mjs) 默认运行
[Terminal-Bench 4.1.0](https://github.com/harbor-framework/terminal-bench/releases/tag/v4.1.0)
中的 CPU 任务 `sound-change-cascade`。Harbor 在不同容器中运行 Agent 和官方验收程序，
保存 trial 记录。脚本使用 Harbor 的 ACP 运行器，自动批准工具调用，在容器中关闭
Git 管理，不上传结果。

使用可信的仓库和容器镜像。在 Windows 仓库根目录使用 PowerShell 7。需要使用 Linux
引擎的 Docker Desktop，以及装有 Git、uv、npm 和独立 Linux x64 Node.js 24 二进制
程序的 WSL2 Ubuntu 22.04。设置 `MAY_TB_DISTRO` 可以更换默认的 WSL 发行版
`Ubuntu-22.04`。仓库所在驱动器需挂载到 `/mnt` 下。Harbor 以 WSL root 身份在独立
挂载命名空间中使用 Docker Desktop 的 guest proxy 套接字。容器可以访问网络。
本地报告和轨迹可能包含提示词、模型输出和命令，请限制访问。

1. 安装工作区依赖，构建并打包本地 May 工作区，组装 Linux 快照。首次准备需要联网。
   源码修改后重新准备。仅在构建产物已更新时使用 `-SkipBuild`。脚本固定使用
   Harbor 0.30.0 和 ACP 客户端 0.12.1。

   ```powershell
   pnpm install --frozen-lockfile
   ./benchmarks/terminal-bench/prepare.ps1
   node --test benchmarks/terminal-bench/harness.test.mjs
   ```

2. 无需模型凭据即可验证通信。本地小任务检查 JSON 汇总和构建顺序。两个命令均使用
   预设模型响应。Harbor 冒烟测试只调用 shell，预期任务得分为零。检查 `end_turn`
   和完成的工具调用。这些测试用于验证连通性。

   ```powershell
   node benchmarks/terminal-bench/mini.mjs --variants D --tasks totals,order
   node benchmarks/terminal-bench/run.mjs smoke --variants D
   ```

3. 执行真实推理时，在 `~/.may/config.json` 中选择一个 `openai-responses` 模型，
   本地端点格式为 `http://127.0.0.1:<port>/v1`。使用 `--profile <name>` 可以覆盖
   `defaultModel`。宿主使用临时令牌转发选定模型的请求，将 provider 密钥留在宿主。
   以下命令会消耗模型额度。配置 D 默认每个 trial 最多允许 100 次推理请求。
   小任务的 Agent 时限为 5 分钟。Harbor 使用 `task.toml` 中的 Agent 时限，
   本地脚本默认将它限制在 30 分钟以内。每个 trial 运行一次，不自动重试。

   ```powershell
   node benchmarks/terminal-bench/mini.mjs --live --variants D --tasks totals,order --repeat 2
   node benchmarks/terminal-bench/run.mjs run --variants D
   ```

准备脚本默认只检出 `sound-change-cascade`。运行 `run.mjs` 时可以传入
`--tasks sound-change-cascade`，也可以用逗号分隔已准备仓库中 `official/tasks`
下的多个本地目录名。脚本不会下载缺失的题目或增加未选择的题目。运行前检查固定的
Git 提交和任务文件内容，运行后对比 Harbor 与本地任务的校验值。脚本从每个
`task.toml` 读取 `task.version` 和 `artifacts`。

其他任务需要满足以下条件。任务在 Linux CPU 上单步执行，Agent 可以联网，验收程序
使用独立容器。环境使用单个基于 Debian 的 `python:3.12` 镜像，按摘要固定版本，
并提供 `/usr/local/bin/python`。不支持 Compose、自定义验收环境或宿主环境变量。
交付物须逐个声明为 `/app` 下带扩展名的文件，不能使用通配符或目录。
目前只用默认任务实测过 Harbor。其他任务请先用 `smoke` 验证，再执行真实推理。

比较配置时，构建基线时使用 `-Baseline` 准备快照，再在同一仓库准备候选快照。
也可以将 `MAY_TB_BASELINE` 设为已保存的构建 ID。通过 `--variants A,B,C,D,E,F,G`
选择实验矩阵。每轮按指定顺序为各任务运行这些配置。A 和 E 使用保存的基线，分别禁用
和启用委派。B 使用当前单 Agent，限制为 64 步。C 增加预算感知，D 再启用交付支持。
F 使用当前委派实现，主 Agent 限制为 32 步，上述两个功能关闭。G 启用这两个功能，
并为主 Agent 保留 100 次共享模型调用中的 8 次和 2 分钟。不同构建之间可能有多项功能差异。

### 比较资源上限与委派方式

用 `--variants G,H,I,J,K,L` 选择其中一组或多组。六组都使用当前构建，
收到相同的任务说明。运行官方题目时，Agent 自行决定是否委派。
放宽上限可能增加模型用量、耗时和费用。

G 至 K 沿用构建中的委派指导和内置 `worker` 通信设置。跨构建比较前，核对报告的
`limits.request.guidance` 和 `limits.request.workerMessaging`。旧构建未记录的值
显示为 `unknown`。K 组的深度上限为 2，允许同级通信时，子任务仍可交换消息。

| 配置 | 转发请求上限 | 共享调用上限 | 共享时限 | 主 Agent 每次 Run 的步数上限 | 变化                                                                                                |
| ---- | -----------: | -----------: | -------: | ---------------------------: | --------------------------------------------------------------------------------------------------- |
| G    |          100 |          100 |  15 分钟 |                           32 | 为主 Agent 保留 8 次调用和 120 秒。                                                                 |
| H    |          180 |          180 |  15 分钟 |                           32 | 只提高两项调用上限。                                                                                |
| I    |          180 |          180 |  30 分钟 |                           80 | 为主 Agent 保留 12 次调用和 120 秒。每个子 Run 最多 64 步、64 次模型调用、128 次工具调用和 750 秒。 |
| J    |          180 |          180 |  30 分钟 |                           80 | 在 I 的基础上为子 Run 设定 24 次模型调用的软预算，收尾倍数为 1.5。                                  |
| K    |          180 |          180 |  30 分钟 |                           80 | 在 J 的基础上启用自适应准入和自动策略，批量等待窗口为 5 秒，并发上限为 3，深度上限为 2。            |
| L    |          180 |            — |        — |                          180 | 单 Agent 运行，启用交付支持和预算感知。                                                             |

G 和 H 使用构建中的默认子 Run 上限，即 24 步、24 次模型调用、48 次工具调用和
300 秒。扣除主 Agent 预留时间后，请求剩余时间还可能缩短子 Run 时限。
计量规则见[子 Agent 委派](subagent-delegation.md)。启用软预算后硬上限仍然生效。

可独立覆盖各项上限，选项对所有选中的配置生效。关闭两项调用上限可能消耗大量额度。
Agent 时限、Run 限制和存储上限仍然生效。

- `--request-limit N` 限制转发服务收到的已认证推理请求数。A 至 G 默认 100 次，
  H 至 L 默认 180 次。使用 `off` 关闭这项上限。
- `--shared-calls N` 设置 G 至 K 的 May 请求级共享调用上限，包括重试和压缩。
  使用大于主 Agent 预留次数的安全整数。使用 `off` 将 `maxModelCalls` 设为 `null`
  并取消调用次数预留。账本仍最多容纳 10,000 条记录。
- `--agent-timeout-seconds N` 为 `run.mjs` 设置正整数秒数上限。Harbor 取此值与题目
  Agent 时限的较小值。使用 `official` 只采用题目时限，`sound-change-cascade`
  为 28,800 秒。该选项不影响验收程序和 May 的共享时限。

### 核验委派和阅读报告

要专门验证委派，请为下方对照准备两个构建快照并显式选择 `handoff`。
该题只支持 E 至 K 的真实推理，会消耗模型额度。小任务仍默认选择 `totals`。

```powershell
node benchmarks/terminal-bench/mini.mjs --live --variants E,F,G --tasks handoff --repeat 2
```

`handoff` 要求主 Agent 核对 worker 计算的库存变动，再与自己的结果合并。
`reward` 只检查答案。`delegated` 要求主 Session 成功调用 `delegate_tasks`，
对应的 worker 以 `files: []` 接收任务，在独立 Session 中读取 `input.json`
并完成任务，期间未使用 shell 或写入工具。`success` 还要求主 Agent 读取输入、
写入 `answer.json` 并回读。可以在 `usage.handoff` 中检查这些证据。
脚本验证工具调用和文件内容，无法判断 Agent 的推理过程。

统计 Run 结果时查看 `usage.outcomes`。子 Agent 为预留交付额度而停止时计为
`limited`。其他失败（包括触发 Run 硬预算限制）计为 `failed`。原始 Session
事件计数 `usage.events` 仍将这两类计入 `run.failed`。主 Agent 让出执行权后，
可以用同一个任务 ID 在新的 Run 中继续。缺少终止事件的 Run 标记为 `incomplete`。

对照每个 trial 的 `limits` 和 `settings`。`source` 标出构建默认值、实验配置、
命令选项或题目限制。旧构建可能缺少默认值，显示为 `unknown`。对照题目的
`officialAgentTimeoutSeconds` 和实际的 `agentTimeoutSeconds`，判断本地上限是否
缩短了时限。`reconciliation` 对比收到的推理请求、已转发请求、Session 调用尝试和
请求账本。转发服务达到上限后，只有实际拒绝请求才计为阻断。缺失的测量值保留为 null。

`hardLimited` 表示观察到硬限制触发，包括转发服务拒绝超额请求、Agent 超时或
Run 超出预算。`childLimited` 包含子任务因预算或预留额度而停止的情况。
主 Agent 正常结束时，`limited` 仍会汇总这些信号。主动提交部分成果本身
只会设置 `partial`。`partialSubmissions` 和
`completeSubmissions` 统计调用 `submit_result` 并让出执行权的次数。
`children` 记录每个子任务跨 Run 的最新结果。`deferred` 和 `rejected`
分别统计本批暂缓和拒绝的任务提议数。

用 `childrenWithRun` 作为 `zeroCompletedChildren` 的分母。账本可用时，
用全部 `childTasks` 作为 `zeroReservationChildren` 的分母。`dispatchToRunMs`
衡量成功委派回执到首个子 Run 之间的时间，包含启动耗时。`delaysMeasured` 给出样本量。
`concurrentToolMs` 统计不同 Session 的工具执行时间重叠了多少毫秒。
`repeatedChildInputs` 统计多个子任务使用相同参数调用 read、glob、grep、shell
或 fetch 的不同输入组合数。相同输入也可能用于必要的复核。

在 `usage.runs` 中按 Session、Run 和任务 ID 查找记录。每条记录包含停止原因、
已知的预算维度、可用的耗时、模型尝试次数、token 用量、工具调用和部分成果。
比较 token 总量前先检查 `complete`。`partial` 包含工具结果摘要值、可用的文件路径
和 Agent 汇报的数字成绩。这些成绩需要独立验证。采集器省略命令原文、原始错误消息和
文件内容。没有错误码的异常可能只留下类型和摘要值。请将任务 ID 和路径作为本地数据保管。

查看 `.test-output/terminal-bench/runs/<id>/report.json` 中的模型与推理配置、
构建提交、工作区变更标记和摘要、任务校验值、工具错误、停止原因、用量和全部计划
trial 的各项比例。每条记录中的 `systemPrompts` 按 `instructions` 字符串的
SHA-256 摘要分组，用 `requests` 记录请求次数。缺少该字符串时，`sha256` 为
`null`。该字段不包含提示词原文。请分开查看 `reward` 和 `success`，后者还要求交付文件存在、
trial 无异常且以 `end_turn` 结束。`delivered` 仅检查文件是否存在。
`sound-change-cascade` 的 `trainMatchRate` 和 `hiddenMatchRate` 在独立验收结果
可用时分别记录训练集与隐藏集的精确匹配率。缺少费用时
保留 null。可以使用 `--prices <file>` 提供 May `TokenPrices` JSON 对象，按每百万
token 的美元价格估算计量完整的费用。详情见 Harbor trial 下的 `agent/trajectory.json`
和 `verifier/reward-details.json`。

对已结束的报告运行 `node benchmarks/terminal-bench/compare.mjs <G-report.json> <candidate-report.json>`。
如果同一份报告包含 G 和候选组，传入两次相同的路径。命令核对模型设置、评测工具版本、
价格和任务校验值，按保存的证据重新判定旧报告中的限制，读取旧报告旁可用的验收明细。
`changeFromG` 表示候选组减去 G。测量值缺失时不计算均值差。解读变化前请核对
trial 数量和构建摘要。比较期间保留构建快照和 `may-terminal-mini`
镜像。完成审查后，只清理不再使用的快照、镜像与本地证据。

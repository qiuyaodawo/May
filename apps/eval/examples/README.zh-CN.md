# 可执行评估 suite

[English](README.md) | **简体中文**

suite 在每个独立目录启动真实 Node.js 命令。命令读取 `input.json`，写入
`result.json`，并通过独立命令、JSON Schema 与文件变化检查完成验收。
两次重复执行同时运行。这个案例是用于生命周期验证的确定性文件任务，记录
说明命令执行情况。真实模型评估使用公共 Agent adapters。

```powershell
pnpm eval validate --suite apps/eval/examples/suite.mjs
pnpm eval run --suite apps/eval/examples/suite.mjs --output .eval-results
pnpm eval report --experiment .eval-results/file-artifact
```

`MAY_EVAL_EXAMPLE_ID` 可以指定新的实验身份。`MAY_EVAL_EXAMPLE_WORKSPACE_ROOT`
可以覆盖工作目录根路径 `.eval-workspaces`。
execution adapter 启用 Node 的 `--permission` 模式，允许读取脚本与工作目录，
写入工作目录。verifier 对 frozen 目录使用相同限制。子进程、worker、native
addon 与 WASI 保持禁用，每个受控命令可以在直接启动的进程退出后确认终止。
suite 只使用可信程序。suite 加载与证据处理拥有宿主权限；强制隔离需要宿主
提供声明了所需能力的环境。

## 比较委派指导和子任务消息

[协作实验](../../../packages/eval/scripts/collaboration/suite.mjs)在相同的
`CoordinationRuntime` 中运行五种配置。每次都从一个主任务开始。主 Agent 可以
自行决定是否委派、分几个阶段和如何分工。D、E 中的 worker 可以向同一父任务下
的其他 worker 发消息。实验复用普通委派的提示词和消息授权，限制为只读和两层
任务树，排除递归委派和并发写入的影响。

| 组别 | 主任务委派 | 策略提示 | 同级消息及使用说明 |
| ---- | ---------- | -------- | ------------------ |
| A    | 关闭       | 无       | 关闭               |
| B    | 开启       | baseline | 关闭               |
| C    | 开启       | adaptive | 关闭               |
| D    | 开启       | baseline | 开启               |
| E    | 开启       | adaptive | 开启               |

四个案例分别检查单个计费边界、三个独立模块、串行数据依赖和生产方与消费方
的接口冲突。验收程序核对是否读取指定源码，并将最终 JSON 与独立预期值做
精确比较。没有委派或发消息也能通过。每次试验使用独立文件副本、相同的模型和
共享额度，最多调用模型 20 次、工具 32 次、执行 180 秒，最多 6 个任务、并发 2。
默认每个案例重复 3 次，种子 42 控制组别顺序，试验串行，共 60 次。

在仓库根目录构建后，先用脚本模型验证 20 种组合，无需凭据。

```powershell
node scripts/run-node-tests.mjs packages/eval/test/collaboration.test.mjs
```

真实实验读取 `MAY_CONFIG_PATH` 指向的配置，未设置时读取 `~/.may/config.json`。
请选择支持工具调用的默认模型。可通过 `MAY_EVAL_REPETITIONS` 设置重复次数。
`validate` 只加载配置，**运行 run 会向 provider 发送案例和源码内容并消耗额度**。
在新一轮实验中使用新的实验 ID，并保持同一轮的模型、价格和工具设置不变。

```powershell
$suite = "packages/eval/scripts/collaboration/suite.mjs"
$env:MAY_EVAL_EXAMPLE_ID = "collaboration-01"
$result = ".test-output/eval-results/$env:MAY_EVAL_EXAMPLE_ID"
pnpm eval validate --suite $suite
pnpm eval run --suite $suite --output .test-output/eval-results
node packages/eval/scripts/collaboration/summarize.mjs "$result/report.json"
pnpm eval compare --baseline $result --baseline-variant B --candidate $result --candidate-variant C
```

查看 `report.json` 中每次试验的 `execution.output.collaboration`，核对任务树、
读取记录和消息。消息的 `deliveredTurn` 只说明分配到了哪一轮，无法证明接收方
采用了它。按案例比较成功率、时间、token 和工具调用，同时检查实际委派率、
子任务数量、重复读取、消息数量和送达情况。缺失的用量保持未知。

用 A→B 估计开放委派的变化，用 B→C 和 D→E 分别估计关闭和开启消息时增强
提示的变化。B→D 和 C→E 分别比较两种提示下开放消息的效果。
`(E-D)-(C-B)` 表示消息能力对提示词效果的影响，按成功率差计算。若模型
没有使用某项能力，实验仍衡量向模型提供该能力的影响。小样本适合发现异常
和形成假设，无法证明方案在大型仓库、写入任务或其他模型中也会获益。

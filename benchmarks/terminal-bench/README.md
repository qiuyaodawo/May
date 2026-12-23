# MaybeCode on Terminal-Bench

[Run the benchmark](../../docs/en/guides/eval.md#run-maybecode-in-terminal-bench) ·
[运行评测](../../docs/zh-CN/guides/eval.md#用-terminal-bench-运行-maybecode)

From the May repository root, follow the linked guide to prepare the local Linux
build, check the ACP connection and run a task. Real trials consume model quota.
`report.json` in `.test-output/terminal-bench/runs/<id>/` records the build,
settings, usage and outcome of each trial. Compare `reward` with `success` and
inspect the verifier details before interpreting a score.

请在 May 仓库根目录按照上方指南准备本地 Linux 构建，检查 ACP 连接后再执行任务。
真实评测会消耗模型额度。每次运行的构建、设置、用量和结果保存在
`.test-output/terminal-bench/runs/<id>/report.json`。解读得分时请对照 `reward`
与 `success`，并核对验收明细。

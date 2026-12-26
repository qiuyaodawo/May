# 开发和验证仓库

[English](../../en/guides/repository-development.md) | **简体中文**

修改 May 源码、文档或工作目录依赖时使用本指南。在仓库根目录执行命令，使用
Node.js 22.16.0 或更新版本，以及 `package.json` 声明的 pnpm 版本，当前为 12.4.2。
`.node-version` 推荐 Node.js 24；离线测试使用 `node:sqlite` backup API。

## 安装与构建

```bash
pnpm install --frozen-lockfile
pnpm build
```

安装使用 lockfile 中的依赖版本。本地存储缺少依赖时需要访问 registry。明确修改
依赖时使用 `pnpm install`，并检查 lockfile 的变化。

根目录构建会检查类型并编译工作目录，使用 esbuild 打包 MaybeCode CLI，并把每个应用的组合
配置 schema 写入 `apps/<application>/dist/<application>-config.schema.json`。
`pnpm --filter @sortedyuan/maybecode build` 同样生成 CLI 打包文件。
`dist/bin.js` 必须与 `dist/cli/` 中的文件一起使用。package 的 library exports
继续使用 TypeScript 编译的模块。CLI 根据选中的命令加载对应功能，图片编码模块和
Web 服务资源在使用时加载。

## 选择相关检查

- 构建之后，`pnpm api:check` 使用 `scripts/api-stability.json`、声明标注和 `api/`
  报告校验公共导出。有意修改 API 后运行 `pnpm api:update`，审阅生成的差异。
  详见 [API 稳定性](../reference/stability.md)。

- `pnpm lint --max-warnings 0`：对每个 workspace package 和应用中 `src/` 下的
  TypeScript 源文件及 `test/` 下的测试文件执行 ESLint 检查（包含带类型信息的异步/穷尽检查、禁止逃生舱口规则与存量基线 `scripts/eslint-ban-hacks-baseline.json`）。
  ESLint 使用 TypeScript 5.9；`tsc -b` 使用 TypeScript 7。CI 在 Ubuntu 和 Node.js 24 上执行 lint。
- `pnpm boundaries:check`：通过 `scripts/check-boundaries.mjs` 校验 5 层包依赖矩阵、公开 `exports` 出口、包内跨子目录封装和运行时循环依赖（存量测试越界与类型环冻结在只减不增的 `scripts/boundaries-baseline.json`）。
- `pnpm baselines:check`：校验 `scripts/boundaries-baseline.json`、`scripts/eslint-ban-hacks-baseline.json` 与 `scripts/file-size-baseline.json` 的完整性；在 PR CI 中额外对比目标分支基线，拒绝新增任何存量豁免条目。
- `pnpm file-size:check`：通过 `node scripts/check-file-size.mjs --all` 对所有受跟踪文件执行 20,000 字节上限与存量基线检查，CI 在 Linux 和 Node.js 24 上运行这项检查。
- `pnpm format`：使用 Prettier（`printWidth: 120`）格式化仓库；`pnpm format:check` 只报告
  未格式化的文件，不修改文件。CI 在 Linux 和 Node.js 24 上运行这项检查。
- `pnpm install` 会注册 Husky 的 `pre-commit` 钩子，钩子对暂存的文件运行
  `scripts/check-file-size.mjs`。依赖已经安装完成的工作副本运行 `pnpm run prepare` 注册钩子。暂存的文件超过 20,000 字节（约 5,000 token）时提交失败；
  按功能把文件分成几个文件之后再提交。lockfile、`api/` 报告、`docs/i18n/` 记录和配置
  schema 不参与检查。Markdown 文件也不参与检查，写给 agent 读的文档除外：名为
  `AGENTS.md`、`CLAUDE.md` 或 `SKILL.md` 的文件，以及根目录 `AGENTS.md` 链接的指南。
  `scripts/file-size-baseline.json` 列出引入钩子时已经
  超过限制的文件；文件符合限制或者被删除之后，把它从清单中移除。
- `pnpm docs:check`：检查双语文件配对、语言链接、本地目标文件和代码围栏配对。
  锚点、表达及示例需要另外检查。
- `pnpm --filter <package-name> test`：检查一个 package，使用其 `package.json` 中
  的名称替换参数。
- 测试把临时数据写入被忽略的 `.test-output/`。私有 package `@sortedyuan/test-support` 提供
  `createTestDirectory(t, name)`（创建 `.test-output/<name>-XXXXXX` 并在测试结束后删除）、
  `trackServer(t, server)` / `closeServer(server)`（安全关闭测试 HTTP/Net 服务并断开长连接），
  以及用于共用目录的 `testOutputRoot`。
- 工作区 `test` 脚本统一通过 `scripts/run-node-tests.mjs` 启动 `node --test`，默认启用单测超时（`MAY_TEST_TIMEOUT_MS`，默认 120000 ms，可被单个用例的 `timeout` 覆盖）以及 `scripts/test-leak-guard.mjs` 活跃句柄泄漏护栏（所有用例结束后若子进程在 `MAY_TEST_LEAK_GRACE_MS`，默认 5000 ms 内未自然退出，则打印 `process.getActiveResourcesInfo()` 并以非零状态失败）。
- `pnpm test` 构建一次工作区，基于构建结果运行离线测试，全部通过后执行文件锁检查。
  工作区单元测试最多并行运行四个 package。`pnpm test:unit` 使用已有的构建结果。
- `pnpm test:locks`：在 `pnpm build` 后运行，通过实际 package 与应用 API 检查
  锁所有权、进程终止、初始化失败和释放。Windows 还通过 PowerShell 与 Windows
  文件 API 控制待删除状态，验证竞争时序。测试数据位于忽略的
  `.test-output/file-lock-matrix/`；Team patch 检查结束后清理临时来源目录对应的应用锁文件。
- `pnpm test:coverage`：执行各个 package 提供的覆盖率检查。
- `pnpm test:fuzz`：通过 `fast-check`（由 `@sortedyuan/test-support` 导出）以更高迭代次数（默认 `MAY_PBT_RUNS=500`）运行核心状态机、权限、预算、调度器、路径沙箱与流式协议属性测试。
- `pnpm test:path-alias`：通过 Windows junction 或 POSIX symlink 使用临时目录，
  检查代码对规范路径的假设；`pnpm test:path-alias:smoke` 运行快速冒烟子集并在 PR CI 的 Windows/macOS 上自动执行。
- `pnpm test:package:maybecode`、`pnpm test:package:plugin`、`pnpm test:package:eval` 和
  `pnpm test:package:scheduler`：在仓库外检查打包后的 package。
- 当改动涉及增删/拆分可发布 package、`package.json` 中的 `dependencies`/`exports` 或 `scripts/release-packages.json` 时，除单个 `test:package:*` 外，必须运行 `pnpm test:package:release -- --directory ../release-package-consumers`，以验证每个发布包的 `README`、`LICENSE` 及外部消费者在 `skipLibCheck: false` 下的 `.d.ts` 编译（第三方依赖的声明文件可能传递依赖 `@types/*`）。
- 在 Windows 上验证涉及 POSIX 权限、`fsync`、信号或进程树的改动时，核对相关测试中标记为 `# SKIP` 的平台专属用例，确保错误包装与状态转移逻辑同时有跨平台单测覆盖；修改测试并发度或新增子进程测试时，避免为冷启动进程设置过短的硬编码超时。

核查退出状态并阅读失败信息。文档检查不会执行示例；package 测试无法单独证明
真实 Provider 的兼容性。

执行 `pnpm test:package:maybecode` 时，设置 `MAY_GIT_CHECKPOINT_TEST_COMMITS=0`
可以验证关闭自动 Git 提交的启动过程。默认打包检查配置启用自动 Git 提交。

## 持续集成

使用测试的 `timeout` 选项设置异步测试的总时限。等待服务就绪时监听相应的事件，
等待状态变化时可以使用 `@sortedyuan/test-support` 提供的 `until(t, probe)`。
测试特定的事件顺序时，由测试观察前一个操作的状态，满足条件后再允许下一个操作继续。

[CI 工作流](../../../.github/workflows/ci.yml) 在推送和 PR 时运行，也支持通过
**Actions → CI → Run workflow** 手动启动。检查环境包括 Linux 的 Node.js 22 和
24，以及 Windows、macOS 的 Node.js 24。

每种环境安装固定版本依赖、构建并执行一遍离线测试。手动启动时，Windows 使用路径别名
测试。Linux 的 Node.js 24 并行运行静态检查、离线测试和浏览器测试三个任务。离线测试
任务还检查示例导入、运行基础示例，并检查 May、MaybeClaw 和 Eval CLI 帮助。浏览器任务
安装无头 Chromium，运行 Web UI、MCP Apps、MaybeCode、MaybeClaw 和 MaybeCode Desktop 的测试。
运行真实 Electron 测试时，CI 在 Xvfb 中启动 Openbox，等 `wmctrl -m` 检测到窗口管理器后，
再测试窗口最大化和还原操作。

独立的 Linux 和 Windows 任务使用 `.node-version`，检查打包后的 MaybeCode、插件
宿主和评估 package。工作目录 package 使用本地 tarball；外部依赖使用 pnpm 存储
或 registry。MaybeCode 检查在隔离的用户目录中配置 Git 身份，用于初始项目 checkpoint。

通过 Actions 或 PR 检查查看任务日志，定位失败位置。环境列表说明检查目标；支持
声明需要成功运行的依据。CI 无需 Provider API key，也不会发布 package。

## 需要额外环境的检查

真实 Provider 检查使用相应 `test:integration` 命令和已经配置的凭据。适用于任意
Provider 的测试使用 `MAY_LIVE_MODEL` 指定的模型配置；没有设置这个变量时，使用
`~/.may/config.json` 中的 `defaultModel`。针对某个 adapter 的 Provider 测试选择
使用该 adapter 的模型配置：

```bash
pnpm --filter @sortedyuan/maybeclaw test:integration
```

MaybeCode 的推理强度测试要求所选模型配置的推理强度能力已知。可以在配置中为这个
模型配置声明 `capabilities`，或者选择能力已知的模型配置：

```bash
MAY_LIVE_MODEL=<profile> pnpm test:integration:maybecode
```

系统剪贴板检查需要 Windows 桌面会话：

```powershell
powershell -NoProfile -STA -File scripts/test-terminal-clipboard.ps1
```

真实终端的输入、快捷键和窗口大小变化需要终端验证，并记录使用环境和执行项目。
单个 Session 的工具、Skills、压缩和重试测试设置 `subagents: false`；取消检查也
覆盖默认委派流程。真实 Provider 与桌面检查独立于 CI 的离线测试。

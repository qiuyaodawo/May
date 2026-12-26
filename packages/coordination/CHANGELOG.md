# @sortedyuan/coordination

## 0.7.0

### Minor Changes

- ef9bed8: Use `maxModelCalls: null` to disable the shared call-count limit while retaining
  usage accounting and the local journal's storage limits. Reserve USD for final
  delivery and inspect capacity after outstanding holds. Opt in to adaptive
  delegation for per-task admission decisions and feedback about duplicate work
  and overlapping file ownership.

  **Breaking change**. Consumers reading `SharedBudgetLimits.maxModelCalls` and
  `DelegationState.budget.maxModelCalls` must handle `null` before arithmetic.
  With `maxCostUsd`, supply a positive `costUsd` per call. Reconcile external
  operations missing provider usage before issuing another call on that ledger.
  `withRequestBudget()` preserves the model's original cost on validation errors
  and completed events. Read shared estimates from the request ledger and set
  Run prices separately when enforcing an independent Run cost limit.

- c48fd1f: Upgrade `@sortedyuan/coding-tools` with streaming windowed reads for large files, optional line numbers and content hash anchors, directory listings, image metadata, fuzzy path suggestions, three-level tolerant `edit` matching with LCS line-ending preservation, multi-edit batches, and `missHint` diagnostics, new `delete`/`move`/`apply_patch`/`question`/`todo` tools, grapheme-safe head/tail shell truncation with disk offload, command output minimization (`minimizeShellOutput`), zero-dependency Bash/PowerShell static command and destructive-Git scanning (`scanShellCommand`), and lazy subdirectory instruction discovery (`loadSubdirectoryInstructions`); extend `@sortedyuan/lsp-tools` with `lsp_implementation`, `lsp_code_actions`, `lsp_call_hierarchy`, `lsp_formatting`, optional deferred diagnostics with staleness and deduplication tracking (`takeDeferredDiagnostics`), and textual completeness cross-check warnings; and add `WorktreeTaskWorkspaceManager`, deadlock-free per-stream concurrency limiting (`createStreamConcurrencyModel`), and optional background delegation tools (`createDelegatedTaskTools`) to `@sortedyuan/coordination`.
- ef9bed8: Let the main Agent reserve time, model calls and tokens for finishing its work.
  With a time reserve, child shell commands now leave time for cleanup before the Run deadline.
  Inspect shared capacity, task usage and partial findings during delegation.
  Optionally run and cancel background children. Interrupted operations with
  uncertain effects now identify the tasks requiring verification before recovery.
  Child Runs now identify delivery reserves for time, calls and tokens with separate error codes.
  Check each delegation batch against the shared budget before creating children.
  Protect first calls and parent continuations from concurrent spending. When a
  batch cannot fit, the parent receives a tool error and can finish directly.
- ef9bed8: Let a parent resume on the first result, the first complete success, or a timed
  batch of child outcomes. Hosts can check capacity again before starting each
  queued turn. Children can submit partial results and continue in the same
  Session after authorization and verification of the saved stage.
- 963cd20: Allow hosts to register guarded tool factories for sub-Agent roles, including LSP and search tools. Apply shared file-scope checks and multi-file locking to rename operations, and propagate edit/write feedback through workspace file plugins.
- 042f59d: Breaking SDK changes for the next 0.x minor release.

  - Install `@sortedyuan/config`, `@sortedyuan/git-workspace`, `@sortedyuan/goals`, or `@sortedyuan/history-memory` for the corresponding former May subpaths. Import the schema from `@sortedyuan/config/schema` and the goal plugin from `@sortedyuan/goals/plugin`. Import the built-in plugins from `@sortedyuan/may/plugin/built-ins`, the model summarizer from `@sortedyuan/may/context`, and the Session catalog from `@sortedyuan/may/session`. The protected-rule helpers for coding tools are in `@sortedyuan/coding-tools`.
  - Pass options to `AgentApplication.open()` and MaybeCode application initialization under `session`, `runtime`, `context`, `permissions`, `plugins`, and `tracing`. For example, move `store` to `session.store`, `model` to `runtime.model`, `permissionPolicy` to `permissions.permissionPolicy`, and the plugin list to `plugins.items`. MaybeCode controller consumers should call operations through `git`, `mcp`, `models`, `goals`, `followUps`, `skills`, or `delegation` as appropriate.
  - Use `Delegation*` and `Subagent*` names from Coordination, including `DelegationConfigError`, `DelegationRequestRun`, and `DelegationRun`. Supply a data directory and optional host messages or agent identity when embedding delegation. For hosts with persisted delegation state, preserve the configured agent version when opening existing sessions. MCP OAuth hosts can supply `loginHint` for their own authorization flow.
  - Catch `MayError`, `ProviderError`, or `LspError` for domain-level error handling. Concrete errors keep their domain class, and typed codes and causes are available through the corresponding error classes.
  - Use `CHANGE_PREVIEW_PRESENTATION_KIND`, `CHANGE_PREVIEW_PRESENTATION_VERSION`, and `LSP_RENAME_PREVIEW_PRESENTATION_KIND` for the canonical `may.change-preview` and `may.lsp-rename-preview` presentation kinds. Readers recognize saved records with the corresponding `maybecode.*` kinds. The history-memory plugin defaults to `may.history-memory.notes`, reads saved `maybecode.context-notes` records, and accepts a custom `stateKey`.

- ff8cb19: Guide agents to choose between working alone, parallel assignments and staged delegation. The built-in worker can now exchange messages with active siblings and resume when no reply is possible. Custom roles must opt in with `messaging: true`. Select `guidance: "baseline"` for the earlier delegation guidance.
- ef9bed8: Set `maxSteps: null` to remove the host step ceiling while keeping explicit Run limits. Existing defaults are unchanged. Consumers of the experimental budget progress hook should handle an absent `remaining.steps` when no ceiling applies.

  Configure child soft budgets and wait policies in MaybeCode. A child can submit a partial result, continue in the same Session after verification, and return its evidence before its hard limit. The main Agent can inspect spendable capacity, compare approaches and stop redundant work. A staged child cancelled by its parent lets an outstanding model call settle without starting new tools. Budget stops retain a `limitedBy` reason in durable outcome inspection. The final main model request with budget awareness enabled accepts only a text answer.

  Workers can exchange authorized sibling messages at the delegation depth limit. Waiting for a message releases the execution slot and reserves capacity for one model call on wakeup. Parents using staged delivery can still send instructions to their own children when sibling messaging is disabled.

- 042f59d: Share durable file writes, JSONL journals, process cleanup, and service tokens
  across the backend. Provider presets and search backends have standalone
  exports. Headless interfaces can use the slash-command registry from
  `@sortedyuan/ui-client/slash-commands`. Terminal and coding-tools imports for
  existing slash commands and search backends continue to work.

  **Breaking changes.** Stop all processes using the same Eval or Scheduler
  storage directory before updating them together. The new file locks initialize
  on first access. Existing records keep their format. For direct consumers of
  `createDelegationPlugin`, pass `externalTools: mcpService` to expose an
  application's MCP tools to delegated runs. Custom host plugins can provide
  `hostTracer` from `@sortedyuan/may/services` for MCP tracing.

### Patch Changes

- e505957: Harden security boundaries, process/lifecycle teardown, protocol parsing, and cross-platform reliability across packages and applications:

  - `@sortedyuan/may`: enforce run-checkpoint fail-closed handling on persistence/context errors, scrub secret-bearing URLs and internal model state from recorded requests and session history tools, sanitize inherited environment variables for Git subprocesses, validate session/catalog mutations and symlink/lock ownership checks, and harden workspace close/compaction transitions.
  - `@sortedyuan/providers`: validate HTTP(S) `baseURL`s without credentials/query/fragment across built-in providers, harden OpenAI/Anthropic/Gemini stream parsing and retry boundaries around billable server tools, cancel unread error response bodies, and isolate capability-discovery caching.
  - `@sortedyuan/media`: enforce unconditional saved-image metadata and filename verification in `FileMediaStore.verify`.
  - `@sortedyuan/observability`: prevent span leaks on invalid end attributes, bound diagnostics attribute limits safely, recover `JsonlFileSpanExporter` directory initialization after transient failures, and guard observer error callbacks.
  - `@sortedyuan/gateway`: guard surrogate-pair text pagination termination, isolate journal compaction/removal queue failures and file handles, and harden May/RPC adapter release, cancellation, and child teardown lifecycles.
  - `@sortedyuan/mcp`: handle all WHATWG SSE line endings in HTTP response bounding, roll back partial subscriptions on failure, and preserve authoritative execution context/signals in guarded MCP tool execution.
  - `@sortedyuan/coordination`: harden delegation/subagent lifecycle, handoff/file-guard bounds, and cancellation/reconciliation paths.
  - `@sortedyuan/scheduler`: persist SQLite exclusive lock metadata cleanly without leaving hot rollback journals, and fix `"at"` job re-enabling, invalid `nextAt` reconciliation, and overlapping tick failure guards.
  - `@sortedyuan/eval`: harden child process-group termination confirmation, unify evaluator error/after-limit grading and unique evaluator ID validation, isolate JSONL event queue failures, and expand sensitive env var stripping in Node eval commands.
  - `@sortedyuan/coding-tools`: fix macOS `killpg` `EPERM` process-group termination races and zombie handling, guard POSIX/Windows PID reuse and container cancellation drains, and strip secret-matching inherited environment variables from host-spawned subprocesses.
  - `@sortedyuan/lsp-tools`: prevent host-mode auto-execution of untrusted workspace `node_modules` binaries, bound shutdown waits, handle missing files cleanly in rename transaction recovery, and sanitize inherited LSP subprocess environments.
  - `@sortedyuan/ui-client`: separate lightweight status SSE/polling mode (`x-may-ui-mode: status` and `/api/ui/status`) from interactive browser invalidation, and cap SSE client line buffers.
  - `@sortedyuan/tui`: guard terminal image dimension probes against invalid escape replies, restore terminal modes on abnormal exit, cap bracketed paste buffers, and sanitize control sequences in single-line views and overlays.
  - `@sortedyuan/web-ui`: prevent transcript DOM thrashing on busy/command toggles, open image previews in an in-page dialog lightbox, validate attachment URLs, catch invalid URL interaction forms without crashing render, and fix zero-hunk diff previews and resize pointer-capture cleanup.
  - `@sortedyuan/maybecode`: scrub `MAYBECODE_CONTROL_TOKEN` from `process.env` before child processes spawn, block `lsp_rename` in read-only team plans, harden case-insensitive permission-rules and `grep`/`glob` protection, exclude lock metadata files from Git checkpoints, release cached worktree MCP hosts and permission stores before worktree deletion, launch `/web` via a `0o600` HTML redirect file, enforce `webSearch: false` in MCP sampling, and restrict `fetch.allowedOrigins` to HTTP(S).

- f59d1f0: Harden core runtime, config locking, workspace containment, shared budget, and provider retry guardrails:

  - `@sortedyuan/may`: export `resolveMayConfigTargetPath` (`@experimental`) and use it in `loadMayConfig` and `updateDefaultMayModel` so symlinked or aliased config paths share the same lock, atomic target, and directory sync; expose `MayConfigWriteError.replaced` so callers can distinguish post-rename directory sync failures; use a monotonic clock (`performance.now()`) in `RunBudgetMeter` so wall-clock adjustments cannot prematurely trigger `durationMs` exhaustion; break the `core/may.ts` ↔ `core/runtime.ts` runtime circular import; use shared durable writes in `FileSessionCatalog`.
  - `@sortedyuan/maybecode`: when `setDefaultModel()` receives a post-rename directory sync error (`MayConfigWriteError.replaced === true`), update in-memory default model state and emit `model.default.changed` so the UI reflects the already-written config while still reporting the storage sync error.
  - `@sortedyuan/coding-tools`: reject dangling intermediate symbolic links in `resolveWritableWorkspacePath`; normalize absolute paths under a non-canonical/symlinked workspace `cwd` before containment checks; bound POSIX/Windows host process group termination, macOS `/bin/ps` probes, and post-exit host pipe closure with hard timeouts.
  - `@sortedyuan/coordination`: clear settled accounting fields (`estimated`, `exceededReservation`, `usage`, `cost`, `reconciliation`) when `FileSharedBudget` transitions a call to `unknown` or re-settles it, preventing `Invalid shared budget estimate` journal validation failures.
  - `@sortedyuan/providers`: chunk built-in `RetryingModel` sleep timers at `2_147_483_647` ms so delays exceeding the 32-bit Node.js timer limit never overflow to 1 ms while keeping custom `sleep` hooks and config schemas compatible.

- Updated dependencies [e505957, 42a2876, c48fd1f, 963cd20, d6030ba, ef9bed8, 042f59d, f59d1f0, 009f792, 0c833a8]
  - @sortedyuan/may@0.3.0
  - @sortedyuan/coding-tools@0.5.0
  - @sortedyuan/goals@0.2.0
  - @sortedyuan/history-memory@0.2.0

## 0.6.0

### Minor Changes

- 9a95d38: Consolidate shared infrastructure and let each application own its configuration schema.

  `@sortedyuan/may`:

  - Breaking: `may-config.schema.json` describes only `providers`, `models` and `defaultModel`; `apps` entries are plain objects validated by their applications. `parseMayConfig` validates the whole file against this schema, so adapter-specific provider options that the schema does not list are rejected. Use a custom adapter name for adapter options outside the built-in list.
  - New: `createApplicationConfigSchema(id, section, title)` composes an application section with the core schema, and `createApplicationConfigValidator(id, section)` validates `apps.<id>`; both report `MayConfigValidationError` with the failing field path.
  - Breaking: `acquireFileLock` uses an operating-system lock that the process exit releases; `recoverFileLock` is removed. Import file locking and access helpers from `@sortedyuan/may/storage`; the `./session/file-access` export is removed.
  - Breaking: `AgentController.listRecoveries()` is required. `AgentWorkspace.workspace` returns the workspace of the selected session without reading it from the application.
  - New exports: `omitUndefined`, `AsyncStateSerializer`, `hasErrorCode` and atomic file writing based on `write-file-atomic`.
  - Session record writes now reject the request or Run that triggered them instead of being dropped.

  `@sortedyuan/providers`:

  - Breaking: DeepSeek, Kimi and Zhipu models share `OpenAICompatibleChatModel`. Their provider-specific error classes are replaced by `OpenAICompatibleApiError`, `OpenAICompatibleProtocolError` and `OpenAICompatibleFinishReasonError` with a `provider` field. Migrate checks such as `error instanceof DeepSeekApiError` to `error instanceof OpenAICompatibleApiError && error.provider === "DeepSeek"`.

  `@sortedyuan/coordination`:

  - Breaking: `resolveSubagentConfiguration` accepts the validated `apps.maybecode.subagents` value instead of the whole configuration. `SubagentHostOptions` requires `requestRecording` and `providerBodyRecording`, and child Sessions use them; `createDelegationPlugin` accepts both options.

  `@sortedyuan/maybecode`:

  - Breaking: the package exports only `runMaybeCode`, `openConfiguredMaybeCode`, `MaybeCodeController` with its event types, and `MaybeCodeUsageError`.
  - Breaking: `MaybeCodeController` exposes the active `application` and `transition()` for queued state changes; read-only forwarders such as `getGoal()`, `modelInfo`, `instructions`, `listSkills()` and the delegation readers move to `controller.application`.
  - Breaking: the classic terminal UI and `--ui classic` are removed; `retained` is the default and `web` remains available.
  - Breaking: deprecated options are removed; use `autoCompaction.mode: "provider-native"`.
  - `apps.maybecode` is validated by the schema exported as `@sortedyuan/maybecode/config/schema`; invalid values report `MayConfigValidationError` with the field path.
  - Team runs and sub-agents follow `apps.maybecode.requestRecording` and `providerBodyRecording`.

  `@sortedyuan/mcp` uses the shared atomic file writing and credential locking. `@sortedyuan/web-ui` shows an error when submitting an approval fails.

- 886bfa6: Add bounded workspace glob and grep tools, HTTP/HTTPS text fetching with address
  validation and network approvals, and configurable host or Docker execution shared
  by coding tools, delegated agents, and team checks. Document execution prerequisites,
  configuration, and the installed MaybeCode workflow in English and Simplified Chinese.

### Patch Changes

- 495b234: Add default-on durable logical model request recording. Sessions retain effective messages,
  tool definitions, provider request bodies and individual attempt outcomes, with
  content reuse and read-only history queries. Built-in providers, retry wrappers,
  application summaries and native OpenAI compaction support awaited recording
  before network execution. MaybeCode exposes requestRecording configuration and
  the WebUI displays saved model requests in record details. Budget wrappers
  preserve request-recording capability.

  New request-history event types require a reader supporting this release.
  Existing histories remain readable; logical recording defaults to required. Provider bodies
  require the independent providerBodyRecording option. Request definitions and references
  are saved in batches before dispatch. Breaking change: custom runtimes
  and adapters must explicitly implement the recording capability before enabling
  required mode, or explicitly select requestRecording: "off" when migrating.
  Authentication remains separate from saved request content.

- 9a95d38: `delegate_tasks` and `validateTaskFiles` accept an empty `files` list, which matches the tool schema. A child with an empty list can read workspace files but cannot modify any file; omitting `files` still leaves writes unrestricted.
- 886bfa6: Keep file-operation cleanup within the caller's operation result. Wait for evaluation process cancellation, MCP subscription and transport cleanup, and delegation request background work before their owners finish closing. Propagate cleanup and delegation cancellation failures to callers.
- Updated dependencies [886bfa6]
- Updated dependencies [9a95d38]
- Updated dependencies [495b234]
- Updated dependencies [886bfa6]
- Updated dependencies [9a95d38]
- Updated dependencies [886bfa6]
- Updated dependencies [886bfa6]
- Updated dependencies [886bfa6]
  - @sortedyuan/may@0.2.0
  - @sortedyuan/mcp@0.4.0
  - @sortedyuan/coding-tools@0.4.0

## 0.5.0

### Minor Changes

- 437b090: Consolidate the framework into `@sortedyuan/may`, including Core, Application,
  Session, Context, permissions, configuration, storage, Skills, plugin hosting,
  services, goals and history memory. Provider implementations use subpaths of
  `@sortedyuan/providers`. Gateway adapters, RPC, delivery and HTTP services use
  `@sortedyuan/gateway`. Capability plugins use their owning package's public
  subpaths; TUI includes keybindings. Update all consumers to use the same framework
  module identities and runtime dependency chain.

  **Breaking:** Replace component dependencies and imports using
  `docs/en/guides/package-subpaths.md` or `docs/zh-CN/guides/package-subpaths.md`.
  Install `@sortedyuan/may` for framework imports such as
  `@sortedyuan/may/session/file-store`; install `@sortedyuan/providers` for protocol
  imports such as `@sortedyuan/providers/deepseek`. Rebuild applications and third-party
  plugins together. Preserve plugin IDs, service IDs, configuration data and saved
  Session state. MaybeCode carries the consolidated dependencies in its published
  installation; its command names remain unchanged.

- c23ff33: Add durable continuation identities and public Session outcome queries. Attached
  coordination agents preserve each continuation identity across cancellation and
  restart, and record their recovery protocol with dispatch. Existing dispatched
  continuations without identity require a verified recovery finding. Hosts wrapping
  coordination adapters must forward their optional recoveryVersion property.

  Preserve the complete Model interface through Goal wrappers, including dynamic
  capabilities and preflight validation before model-call accounting. Locally rejected
  requests keep known usage and produce no physical-attempt record.

### Patch Changes

- 437b090: Reject pending Session continuations after runtime closure. Preserve active
  conversation ownership when concurrent adapter calls target the same Session.
  Attached coordination runs enforce both coordinator and host budgets and recover
  later turns using the host's stable initial input identity.
- c23ff33: Provide shared local file access, writer ownership and durable replacement through
  the `@sortedyuan/may/storage` entry. Configuration, media, MCP and
  delivery reuse this storage module. Session's file
  subpaths reexport the same functions and retain shared lock state and behavior.
- c23ff33: Expose structural contribution registries and separate Application execution,
  history and state service interfaces. Application service views preserve identity
  through plugin replacement and reject access before creation or after closure.

  **Breaking:** `ApplicationAccess.get()` and `GoalsPluginOptions.createAgent` now
  expose `ApplicationFacade`. Type plugin integrations against the required service
  interfaces. Application closing, plugin updates and skill activation belong to
  the host. `services.toolSources.snapshot()` returns `Iterable<Tool>`; consumers
  that need catalog methods can construct a `ToolRegistry` from that iterable.

- Updated dependencies [437b090]
- Updated dependencies [c23ff33]
- Updated dependencies [437b090]
- Updated dependencies [1dd118f]
- Updated dependencies [c23ff33]
- Updated dependencies [c23ff33]
- Updated dependencies [c23ff33]
  - @sortedyuan/may@0.1.0
  - @sortedyuan/mcp@0.3.0
  - @sortedyuan/coding-tools@0.3.0

## 0.4.0

### Minor Changes

- 将组件插件工厂、Coordination 插件和 Session 历史工具集中到所属包的公开子路径。
  Application 与 MaybeCode 使用新的导入及运行时依赖。公开发布范围为 38 个包。

  这是包路径的破坏性变更。使用方需要更新依赖声明、源码导入及加载这些模块的配置：

  | 原包                              | 公开子路径                                | 需要安装的包                  |
  | --------------------------------- | ----------------------------------------- | ----------------------------- |
  | `@sortedyuan/plugin-models`       | `@sortedyuan/plugin-services/models`      | `@sortedyuan/plugin-services` |
  | `@sortedyuan/plugin-runtime`      | `@sortedyuan/plugin-services/runtime`     | `@sortedyuan/plugin-services` |
  | `@sortedyuan/plugin-permissions`  | `@sortedyuan/plugin-services/permissions` | `@sortedyuan/plugin-services` |
  | `@sortedyuan/plugin-skills`       | `@sortedyuan/plugin-services/skills`      | `@sortedyuan/plugin-services` |
  | `@sortedyuan/plugin-coordination` | `@sortedyuan/coordination/plugin`         | `@sortedyuan/coordination`    |
  | `@sortedyuan/session-tools`       | `@sortedyuan/session/tools`               | `@sortedyuan/session`         |

  选择包含这些子路径的发布版本，重新安装依赖并编译使用方。六个原包从本仓库的发布清单移除。
  插件 ID、ServiceToken ID、持久状态格式、函数名称及生命周期行为保持不变。
  迁移说明见 `docs/zh-CN/guides/package-subpaths.md` 和 `docs/en/guides/package-subpaths.md`。

### Patch Changes

- Updated dependencies
  - @sortedyuan/session@0.5.0
  - @sortedyuan/application@0.3.2

## 0.3.1

### Patch Changes

- 941b411: Coordinate writer-lock creation and deletion for coordination journals, resource journals and remote workers across processes. Preserve owner files after process termination. Upgrade all processes sharing a data directory together and retain `.lock.access` and `.lock.access.gate` during use and recovery.
- Updated dependencies [941b411]
  - @sortedyuan/session@0.4.0
  - @sortedyuan/application@0.3.1

## 0.3.0

### Minor Changes

- 749fadc: Coordinate journal inspection with appends, tail repair and checkpoint replacement across processes, preserving complete snapshots during concurrent reads and writes on Windows.

  Breaking change: each journal now keeps permanent `.access` and `.access.gate` files. The first open or inspection requires directory write permission to create them. For existing data, stop the hosts, upgrade all processes sharing the directory, and run an inspection with directory write permission before assigning read-only access to monitors. Keep the access files readable to monitors and preserve them while any reader or writer is active.

### Patch Changes

- Updated dependencies [749fadc]
- Updated dependencies [749fadc]
  - @sortedyuan/application@0.3.0
  - @sortedyuan/session@0.3.0

## 0.2.1

### Patch Changes

- Updated dependencies [92fc3b9]
  - @sortedyuan/permissions@0.2.1
  - @sortedyuan/application@0.2.1

## 0.2.0

### Minor Changes

- 0dc3f68: 新增宿主已经持有 Session 的任务适配器 `createAttachedApplicationAgent`：
  宿主提供 Session 所有者与每轮的 submit 选项，agent 负责输入身份、让出边界与任务
  取消信号，并且拒绝第二个执行方并发认领同一个 Session，也不打开或关闭宿主的
  application。`CreateCoordinationOptions.sessionIds` 允许根任务直接使用宿主已有的
  Session。`TaskSpec.files` 声明任务可以修改的工作区相对文件，委派工具接受并校验
  该字段。`delegationTool`（导出为 `createDelegationTool`）新增 `agents`、
  `guidance` 与 `maxInputBytes` 选项，使描述与限制由宿主决定。
  `FileSharedBudget` 新增 `reserveCall`、`settleCall`、`markCallUnknown` 与
  `runExternal`，供宿主在模型调用之外（例如 provider 原生上下文压缩）预留并计账。
  `runExternal(id, reservation, operation)` 按结果中的 provider usage 结账；结果没有
  usage 时按预留值保守计账，并在账本中把该次调用标记为 `estimated`。
  `SharedBudgetTotals` 新增 `usageComplete`：只有每次调用都按 provider 上报的 usage
  结账时它才为 `true`，因此估计值不会被当成完整统计。
  `sharedBudgetTotals` 在账本没有配置 `maxTotalTokens` 或 `maxCostUsd` 时不再因为单次
  调用超出预留值而阻塞，调用次数上限仍然生效。
  `validateTaskFiles` 导出用于校验文件声明。
  `createApplicationAgent` 新增 `onOpen` 回调，允许宿主在提交任务前将独立的会话状态绑定到
  刚打开的 application。
  `resolveRecovery` 允许宿主在 runtime 尚未启动且没有活动任务时，为 queued 或 waiting
  任务记录经过核对的终态，支持中断请求的人工处理。任务尚未提交输入就失败时保留原始错误信息。
- 88e7d69: 增加经过验证的版本化执行关联信息，连接 scheduler、coordination、Agent adapter、
  Session、Run 与模型请求。Session 继续执行记录先前 Run 身份；远程业务去重独立于
  trace parent。Scheduler 可选启用遥测，并依赖 Core 的公开接口。

  增加可选 service 查询、本地诊断与独立指标服务，以及可复用的 UI 诊断面板。宿主可以
  按会话范围查询执行记录、刷新模型能力，并独立管理遥测资源。子 Agent 预算包装保留
  模型配置、能力版本和物理请求观察信息。

- 02789c6: Export `coordinationInput` and `createCoordinationTools` so hosts can compose the existing delegation, messaging, and handoff workflow with their own persistent Agent conversations. Export `validateCoordinationSnapshot` for validating durable state before host-specific recovery decisions. Recovery now recognizes cancelled permission requests as evidence that the corresponding tool did not start.
- 63f68e5: Breaking change: package names use the `@sortedyuan` npm scope. Update dependency
  names, imports, pnpm filters, and configured module specifiers from `@may/` to
  `@sortedyuan/`, then reinstall dependencies. MaybeCode provides the `maybecode`
  command and its headless API through `@sortedyuan/maybecode`.

  Plugin IDs, saved Session data, configuration locations, and the Anthropic message
  state format retain their existing identities. OpenTelemetry instrumentation
  uses `@sortedyuan/observability`; update filters that select instrumentation by name.

  The TUI package includes the PNG declarations required by its image dependency,
  so consumers can type-check installed declarations with `skipLibCheck: false`.

- 88e7d69: 扩展 Usage 的缓存、reasoning、其他计量、包含关系、完整性与 provider 金额；提供版本化
  价格配置和可替换的计价接口。RunBudget、FileSharedBudget 与遥测使用同一计价结果，
  费用记录保留币种、来源、版本和完整性。保留现有输入输出 USD 单价配置，USD 预算需要
  完整的 USD 计价。OpenAI、兼容 provider 与 Anthropic adapter 保存 provider 计量明细。
  共享预算包装透传模型执行前验证，验证过程不消耗预留额度。包装模型动态提供最新的
  能力版本、配置和限制，保留能力发现与刷新产生的更新。
  已完成响应的 schema 验证失败时保留已知用量并结算一次，错误继续携带已计算费用供
  外层预算使用。`settleCall()` 支持可选的已计算费用。计价异常保留已知 token 统计并
  将费用完整性标记为 false；响应拒绝和计账失败的原因都会保留。

### Patch Changes

- 1e9bdfc: 修复 Session 文件对 `input.generated` 的读取校验，使 Hook 追加的继续执行消息和分支继承的已交付补充输入能够恢复。

  Plugin replacement 等待已接受的状态更新完成保存，并在替换准备期间拒绝新的状态写入。

  ContextController 新增可选的 `commitCompaction(result)`，用于标记替换后的 Context 已经成功保存。AgentApplication 在保存成功后调用该方法；完成 Hook 的错误继续传递，活动 Context 和持久化记录保持一致。

  Remote CoordinationWorker 将已保存的取消意图发送给分离的外部执行，并通过恢复查询确认结果。

  PowerShell shell 工具根据最后执行命令的状态返回 exitCode，失败的 cmdlet 返回非零值。

- 78bde1d: `BatchSpanProcessor` 在 exporter 同步抛出错误后能够完成 `forceFlush()` 和 `shutdown()`，
  并继续导出后续批次。重复调用 `TaskWorkspaceManager.prepare()` 保留目录校验，
  不再追加相同的 workspace 状态记录。
- 422e404: Add trusted Tool.workspaceEffect metadata, an approved-tool execution check, deferred
  Git workspace initialization, and lightweight repository summaries. Delegated Agents
  can share the host's execution check. Built-in file readers and session coordination
  tools declare that they preserve workspace files.

  MaybeCode prepares checkpoints immediately before the first approved modifying tool
  in each request, sharing preparation across main and delegated Agents and retaining
  the lease through Goal verification. Startup and read-only requests leave Git state
  unchanged. Each modifying request saves existing user edits before accepting tool writes.

- c8c14c7: Skills 初始提供名称、描述及兼容要求，通过 `skill_read` 按需读取正文与资源；
  保留已激活文档的 Session 持久化行为，并明确指令贡献顺序。

  委派工具描述提供任务说明和等待流程，动态指令提供共享 workspace、角色和请求限制，
  仅在委派工具可用时注入。子 Agent 指令提供文件范围及报告要求。

  新增基础与项目指令来源、运行前刷新及权限模式 callbacks，使子 Session 按顺序接收
  自己的运行环境、项目规则与任务说明。

- Updated dependencies [0dc3f68]
- Updated dependencies [88e7d69]
- Updated dependencies [1e9bdfc]
- Updated dependencies [8df2b63]
- Updated dependencies [02789c6]
- Updated dependencies [c8c14c7]
- Updated dependencies [8df2b63]
- Updated dependencies [2a44905]
- Updated dependencies [422e404]
- Updated dependencies [e3736f6]
- Updated dependencies [88e7d69]
- Updated dependencies [88e7d69]
- Updated dependencies [5d3b04a]
- Updated dependencies [0dc3f68]
- Updated dependencies [89bcd8d]
- Updated dependencies [78bde1d]
- Updated dependencies [89bcd8d]
- Updated dependencies [0dc3f68]
- Updated dependencies [63f68e5]
- Updated dependencies [88e7d69]
  - @sortedyuan/application@0.2.0
  - @sortedyuan/session@0.2.0
  - @sortedyuan/core@0.2.0
  - @sortedyuan/permissions@0.2.0

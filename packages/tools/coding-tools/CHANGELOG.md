# @sortedyuan/coding-tools

## 0.5.0

### Minor Changes

- c48fd1f: Upgrade `@sortedyuan/coding-tools` with streaming windowed reads for large files, optional line numbers and content hash anchors, directory listings, image metadata, fuzzy path suggestions, three-level tolerant `edit` matching with LCS line-ending preservation, multi-edit batches, and `missHint` diagnostics, new `delete`/`move`/`apply_patch`/`question`/`todo` tools, grapheme-safe head/tail shell truncation with disk offload, command output minimization (`minimizeShellOutput`), zero-dependency Bash/PowerShell static command and destructive-Git scanning (`scanShellCommand`), and lazy subdirectory instruction discovery (`loadSubdirectoryInstructions`); extend `@sortedyuan/lsp-tools` with `lsp_implementation`, `lsp_code_actions`, `lsp_call_hierarchy`, `lsp_formatting`, optional deferred diagnostics with staleness and deduplication tracking (`takeDeferredDiagnostics`), and textual completeness cross-check warnings; and add `WorktreeTaskWorkspaceManager`, deadlock-free per-stream concurrency limiting (`createStreamConcurrencyModel`), and optional background delegation tools (`createDelegatedTaskTools`) to `@sortedyuan/coordination`.
- 963cd20: Add a host web_search tool with DeepSeek and Zhipu backends and explicit Tool.usage(output) reporting. Support optional edit/write diagnostic feedback, multi-file guards, interactive process stdin, workspace path mapping, and writable execution caches. Export atomicWriteText and createTextChangePreview for host integrations.
- ef9bed8: Expose remaining Run limits to model hooks. MaybeCode supports a configurable main step ceiling in ACP and settings. It shortens repeated large tool outputs and reserves the delivery window after the first step by rejecting new delegations and background shell starts. Set `apps.maybecode.budgetAwareness` to `false` to disable these changes to model requests and tool availability. Set `apps.maybecode.delivery` to `false` to disable incremental delivery instructions and in-memory snapshots of workspace text files.
- 042f59d: Breaking SDK changes for the next 0.x minor release.

  - Install `@sortedyuan/config`, `@sortedyuan/git-workspace`, `@sortedyuan/goals`, or `@sortedyuan/history-memory` for the corresponding former May subpaths. Import the schema from `@sortedyuan/config/schema` and the goal plugin from `@sortedyuan/goals/plugin`. Import the built-in plugins from `@sortedyuan/may/plugin/built-ins`, the model summarizer from `@sortedyuan/may/context`, and the Session catalog from `@sortedyuan/may/session`. The protected-rule helpers for coding tools are in `@sortedyuan/coding-tools`.
  - Pass options to `AgentApplication.open()` and MaybeCode application initialization under `session`, `runtime`, `context`, `permissions`, `plugins`, and `tracing`. For example, move `store` to `session.store`, `model` to `runtime.model`, `permissionPolicy` to `permissions.permissionPolicy`, and the plugin list to `plugins.items`. MaybeCode controller consumers should call operations through `git`, `mcp`, `models`, `goals`, `followUps`, `skills`, or `delegation` as appropriate.
  - Use `Delegation*` and `Subagent*` names from Coordination, including `DelegationConfigError`, `DelegationRequestRun`, and `DelegationRun`. Supply a data directory and optional host messages or agent identity when embedding delegation. For hosts with persisted delegation state, preserve the configured agent version when opening existing sessions. MCP OAuth hosts can supply `loginHint` for their own authorization flow.
  - Catch `MayError`, `ProviderError`, or `LspError` for domain-level error handling. Concrete errors keep their domain class, and typed codes and causes are available through the corresponding error classes.
  - Use `CHANGE_PREVIEW_PRESENTATION_KIND`, `CHANGE_PREVIEW_PRESENTATION_VERSION`, and `LSP_RENAME_PREVIEW_PRESENTATION_KIND` for the canonical `may.change-preview` and `may.lsp-rename-preview` presentation kinds. Readers recognize saved records with the corresponding `maybecode.*` kinds. The history-memory plugin defaults to `may.history-memory.notes`, reads saved `maybecode.context-notes` records, and accepts a custom `stateKey`.

- ef9bed8: Add a Run-scoped background shell tool with incremental bounded output, polling, resource snapshots and cancellation. MaybeCode exposes it to the main agent with the default workspace tools and permission policy. Foreground shell timeouts now report partial output.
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

- 42a2876: Wait for terminated host process groups to exit before `close()` completes on macOS and Linux.
- d6030ba: Handle macOS `EPERM` from negative-PGID `SIGKILL` during host process-group termination by probing live group members via `/bin/ps` and signaling surviving processes before waiting for exit.
- f59d1f0: Harden core runtime, config locking, workspace containment, shared budget, and provider retry guardrails:

  - `@sortedyuan/may`: export `resolveMayConfigTargetPath` (`@experimental`) and use it in `loadMayConfig` and `updateDefaultMayModel` so symlinked or aliased config paths share the same lock, atomic target, and directory sync; expose `MayConfigWriteError.replaced` so callers can distinguish post-rename directory sync failures; use a monotonic clock (`performance.now()`) in `RunBudgetMeter` so wall-clock adjustments cannot prematurely trigger `durationMs` exhaustion; break the `core/may.ts` ↔ `core/runtime.ts` runtime circular import; use shared durable writes in `FileSessionCatalog`.
  - `@sortedyuan/maybecode`: when `setDefaultModel()` receives a post-rename directory sync error (`MayConfigWriteError.replaced === true`), update in-memory default model state and emit `model.default.changed` so the UI reflects the already-written config while still reporting the storage sync error.
  - `@sortedyuan/coding-tools`: reject dangling intermediate symbolic links in `resolveWritableWorkspacePath`; normalize absolute paths under a non-canonical/symlinked workspace `cwd` before containment checks; bound POSIX/Windows host process group termination, macOS `/bin/ps` probes, and post-exit host pipe closure with hard timeouts.
  - `@sortedyuan/coordination`: clear settled accounting fields (`estimated`, `exceededReservation`, `usage`, `cost`, `reconciliation`) when `FileSharedBudget` transitions a call to `unknown` or re-settles it, preventing `Invalid shared budget estimate` journal validation failures.
  - `@sortedyuan/providers`: chunk built-in `RetryingModel` sleep timers at `2_147_483_647` ms so delays exceeding the 32-bit Node.js timer limit never overflow to 1 ms while keeping custom `sleep` hooks and config schemas compatible.

- 0c833a8: Enable `TCP_NODELAY` on Gateway TCP RPC client sockets to avoid Linux Nagle/Delayed-ACK round-trip stalls and destroy stdio child streams on close; keep bounded termination and shutdown timeout timers referenced while awaited so Node 22 event loops do not exit before timeout settlement.
- Updated dependencies [e505957, c48fd1f, ea91c8c, ef9bed8, 009f792, 042f59d, f59d1f0, 963cd20]
  - @sortedyuan/may@0.3.0
  - @sortedyuan/providers@0.5.0

## 0.4.0

### Minor Changes

- 886bfa6: Add bounded workspace glob and grep tools, HTTP/HTTPS text fetching with address
  validation and network approvals, and configurable host or Docker execution shared
  by coding tools, delegated agents, and team checks. Document execution prerequisites,
  configuration, and the installed MaybeCode workflow in English and Simplified Chinese.

### Patch Changes

- Updated dependencies [886bfa6]
- Updated dependencies [9a95d38]
- Updated dependencies [495b234]
- Updated dependencies [886bfa6]
- Updated dependencies [9a95d38]
- Updated dependencies [886bfa6]
  - @sortedyuan/may@0.2.0

## 0.3.0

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

### Patch Changes

- Updated dependencies [437b090]
- Updated dependencies [c23ff33]
- Updated dependencies [437b090]
- Updated dependencies [1dd118f]
- Updated dependencies [c23ff33]
- Updated dependencies [c23ff33]
- Updated dependencies [c23ff33]
  - @sortedyuan/may@0.1.0

## 0.2.0

### Minor Changes

- c8c14c7: Add `codingRuntimeInstructions` to generate workspace, operating system, shell syntax, session role and origin, and optional permission and assignment information. Shell runtime guidance now contains syntax instructions, and composed project instructions include their source file path.

  Preserve shell metadata across `ToolRegistry` snapshots so applications can include the available shell in runtime instructions after tool composition. Model-facing tool definitions retain their existing fields.

- 0dc3f68: `read`、`edit` 与 `write` 工具新增可选的 `guard` 选项。守卫收到已经过工作区路径保护
  解析的路径，并在同一把按规范化路径取得的锁内执行读取或修改，因此宿主可以把
  “读取并记录版本”“检查并写入”各自实现为一个完整操作边界，用于多个执行方共享
  同一个工作区的场景。读取返回模型实际看到的内容，写入返回最终写入的内容。
  `createCodingTool` 与 `createCodingTools` 接受同一个 `guard`，`workspaceFileKey`
  提供与工具一致的路径键（含 Windows 大小写处理）。不提供 `guard` 时行为不变。
- b3980fd: Breaking change: coding tools execute directly on the host. The `environment` option and the `environmentId` and `platform` fields on `WorkspacePath` have been removed. Configure tools with a host workspace `cwd` and select the shell executable through `ShellProfile`. Applications requiring execution isolation must provide it outside the coding tools.
- 5d3b04a: Add opt-in persistent allow and deny rules with trusted scope, tool-definition
  binding, creator identity, expiry and revocation. Provide a versioned file store
  with atomic replacement and a single writer lock through
  `@sortedyuan/permissions/file-store`. Rule storage and event persistence failures stop
  tool execution. Explicit denials take precedence, and `requireApproval` requests
  always require a fresh decision.

  Expose trusted rule management and persistent approval resolution through
  Application and Workspace controllers. Persist rule events in Session history
  without adding them to model context. Add persistent approval ranges and rule
  management controls to terminal and Web UI components, with host-owned creator
  identity. Agent adapters accept trusted execution scopes and persistent approval
  metadata. Export workspace path checks for host permission policies.

  Provide `beforeCheck` for one-time execution preparation from immutable inputs,
  and keep Application tool previews separate from repeated permission evaluations.

  Add `apps.maybecode.persistentRules` and `apps.maybeclaw.persistentRules` to the
  configuration schema. Both default to false. MaybeCode stores project rules in
  `.may/permission-rules.json`; MaybeClaw stores them in its data directory and
  restricts management to operators.

  Compatibility: the public `ApprovalDecision`, `PermissionEvent` and
  `SessionEvent` unions gain variants. Exhaustive TypeScript consumers must add
  `allow-persistent` and `rule.created` / `rule.revoked` / `rule.used` handling.
  Access `requestId` only after narrowing to `approval.resolved` or
  `approval.cancelled`, and offer persistent approval only when request metadata
  exists. Supply a trusted `createdBy` identity when resolving it. Existing policy
  return values and existing Session histories remain supported. Readers of
  histories containing rule events must use the updated Session package.

- 63f68e5: Breaking change: package names use the `@sortedyuan` npm scope. Update dependency
  names, imports, pnpm filters, and configured module specifiers from `@may/` to
  `@sortedyuan/`, then reinstall dependencies. MaybeCode provides the `maybecode`
  command and its headless API through `@sortedyuan/maybecode`.

  Plugin IDs, saved Session data, configuration locations, and the Anthropic message
  state format retain their existing identities. OpenTelemetry instrumentation
  uses `@sortedyuan/observability`; update filters that select instrumentation by name.

  The TUI package includes the PNG declarations required by its image dependency,
  so consumers can type-check installed declarations with `skipLibCheck: false`.

- cefc5e9: Discover project instructions from the nearest project root through the startup workspace. Each directory selects a non-empty `AGENTS.override.md`, configured project filename, or fallback filename in that order. Preserve parent-to-child ordering and source paths while keeping the tool workspace unchanged.

  Expose the complete ordered `projects` list and `formatCodingProjectInstructions`; retain `project` as the nearest individual document. Add configurable project root markers and fallback filenames, and enforce a combined project-document size limit.

### Patch Changes

- 1e9bdfc: 修复 Session 文件对 `input.generated` 的读取校验，使 Hook 追加的继续执行消息和分支继承的已交付补充输入能够恢复。

  Plugin replacement 等待已接受的状态更新完成保存，并在替换准备期间拒绝新的状态写入。

  ContextController 新增可选的 `commitCompaction(result)`，用于标记替换后的 Context 已经成功保存。AgentApplication 在保存成功后调用该方法；完成 Hook 的错误继续传递，活动 Context 和持久化记录保持一致。

  Remote CoordinationWorker 将已保存的取消意图发送给分离的外部执行，并通过恢复查询确认结果。

  PowerShell shell 工具根据最后执行命令的状态返回 exitCode，失败的 cmdlet 返回非零值。

- 422e404: Add trusted Tool.workspaceEffect metadata, an approved-tool execution check, deferred
  Git workspace initialization, and lightweight repository summaries. Delegated Agents
  can share the host's execution check. Built-in file readers and session coordination
  tools declare that they preserve workspace files.

  MaybeCode prepares checkpoints immediately before the first approved modifying tool
  in each request, sharing preparation across main and delegated Agents and retaining
  the lease through Goal verification. Startup and read-only requests leave Git state
  unchanged. Each modifying request saves existing user edits before accepting tool writes.

- Updated dependencies [02789c6]
- Updated dependencies [422e404]
- Updated dependencies [88e7d69]
- Updated dependencies [88e7d69]
- Updated dependencies [0dc3f68]
- Updated dependencies [78bde1d]
- Updated dependencies [89bcd8d]
- Updated dependencies [63f68e5]
- Updated dependencies [88e7d69]
  - @sortedyuan/core@0.2.0

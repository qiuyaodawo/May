# @sortedyuan/web-ui

## 0.5.0

### Minor Changes

- c48fd1f: Add native-scrollback `InlineRenderer` (`createTuiRenderer`, `maybecode --ui inline`), streaming tail-healing Markdown, zero-dependency syntax and intra-line diff highlighting, smart paste folding, `@file#start-end` mentions, persistent editor history, image attachment chips, collapsible exploration tool groups, `Spinner`, `StatusBar`, and `DEFAULT_LIGHT_THEME` (`/theme`) to `@sortedyuan/tui` and MaybeCode; add encode-once bounded per-client `SseEventFeed` and optional `estimatedCostUsd`, multimodal image `attachments`, and approval denial `feedback` to `@sortedyuan/ui-client`; upgrade `@sortedyuan/web-ui` with full GFM + syntax highlighting, unified/side-by-side diff with PR-style inline review comments, image paste/drop/picker uploads, `@` file autocomplete, client-side Markdown/sanitized JSON export, and Web Locks cross-tab notification deduplication (plus in-app desktop onboarding, image drop, and Multi-Agent Inbox in `apps/maybecode-desktop`); and add headless `maybecode run` / `-p` / stdin / JSONL / `--worktree`, `maybecode acp` stdio JSON-RPC server, `/mode` & `/plan`, `/btw`, `/queue`, custom `.may/commands/*.md` templates, and `/export [--sanitize]` to `@sortedyuan/maybecode`.
- a3d720f: Redesign the shared Web UI workbench into a monochrome engineering workbench (explicit light/dark/system appearance toggle, accessible borderless composer dropdowns, full-width left-aligned transcript stream, draggable sidebar and details panel widths, compact single-row tool cards with execution duration badges, context usage ring indicator, wide split-pane diff viewer with dual line-number gutters, and optional `sidebarHeader`/`sidebarFooterActions` shell slots), add `UiContextUsage` and tool timing metadata to `@sortedyuan/ui-client`, add `--ready-json` structured host startup mode to `maybecode --ui web`, and introduce the single-sidebar local-first Electron desktop client (`apps/maybecode-desktop`).
- ab73dd2: Polish the Web workbench layout, dialogs, diff list, accessibility, and localization:

  - Move the tool row inspect button into a reserved right slot inside the summary bar so hover actions never overlap status/duration/chevron and expanded tool cards align with the transcript column width.
  - Replace raw `confirm()` on worktree deletion and fix session deletion dialogs using `createModalDialog` with right-aligned `.dialog-actions` and solid danger primary buttons.
  - Restructure diff file rows into semantic status letter, directory-truncating path (keeping filenames visible), right-aligned tabular line counts, and concise restore labels.
  - Streamline the topbar to two right-side actions by making the Git branch pill a `<button>` that opens worktrees and moving session export into the details drawer header.
    - **Breaking API change (`createWorkspaceUI`)**: `createWorkspaceUI().status` is now `HTMLButtonElement` instead of `HTMLSpanElement`. Update any code or types narrowing on `HTMLSpanElement` accordingly.
  - Quiet the reading toolbar by hiding zero-value counters and hiding the empty history controls container.
  - Add a subtle `Ctrl N` / `⌘N` hint to the sidebar New button, a rotating chevron to reasoning blocks, copy icon + 1.5s auto-reset feedback, and `aria-activedescendant` tracking in `createChoiceMenu`.
  - Deduplicate `.workspace-patch` stylesheet rules, restyle native `<select>` inside MaybeClaw modals with a CSP-safe monochrome chevron, and localize additional workbench strings for `zh-CN` / `en` via an internal `ui-text` module.

- 9127904: Refine the Web and Desktop workbench visual hierarchy and remove persistent debugging chrome:

  - Collapse the reading filter toolbar, in-session history search bar, and per-run toggle headers by default; add a quiet topbar toggle button and `Ctrl/Cmd+F` shortcut to reveal them on demand while keeping urgent jump-to-approval, jump-to-latest, and pagination controls automatic.
  - Replace the native browser checkbox in the "Errors only" filter with a styled monochrome pill toggle while preserving accessible checkbox semantics.
  - Switch the topbar sidebar button to a `panel-left` icon without a stuck expanded background fill, and remove repetitive code icons from idle session rows.
  - Refine user prompt blocks (borderless soft surface), composer elevation and alignment, dark/light contrast calibration, Windows variable-font stack, and low-saturation syntax highlighting tokens for code blocks.

- 5009ad7: Refine the details drawer, empty welcome surface, and modal utilities:

  - Convert detail panel metadata into a compact two-column key-value grid with single-line monospace ellipsis + hover tooltips for paths and session identifiers, replace full-width stacked action buttons with a compact inline action row, and use an accessible `×` icon close button.
  - Support double-clicking the topbar session title to open the rename dialog when `session.rename` is available.
  - Add `.button.ghost` and `.sr-only` utility classes and refine session empty-state spacing and suggestion pills.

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

- c7967a4: Show an empty file changes view for read-only runs and Sessions with no checkpoints. Both viewers omit the version comparison when no versions are available. Unavailable Git comparisons report the reason in MaybeCode.
- 789df81: Center and enrich the empty session welcome view with a monochrome emblem, workspace/branch context pill, and balanced vertical alignment, and keep composer attachment and choice controls on a single horizontal row without stranding the attach button.
- c496a0f: Simplify the Web workbench. The header no longer shows a resource-kind tag, the sidebar no longer shows the PREVIEW and LOCAL WORKSPACE labels, and the empty state shows only the product subtitle and suggestions. The composer no longer shows a mode label. Assistant replies no longer carry a "May" label, and approval cards no longer carry an eyebrow label. The reading toolbar hides its tool controls when there are no tool calls and hides itself when it has nothing to show. History search appears only when the transcript has content, and the clear-search button appears only during an active search. The sidebar shows the loaded count only while more records remain. The selected resource, approval card, buttons and composer use neutral colors without shadows or backdrop blur, font sizes are limited to 12, 14, 16 and 22 px, and the unused `--shadow` custom property is removed. Icons come from Lucide: `@sortedyuan/web-ui` now depends on `lucide` and serves the icon module at `/webui/icons.js` with Lucide's element factory under `/webui/lucide/`. The mobile sidebar close button and the tool card expand marker use Lucide icons instead of text characters.

  `ApplicationUiHost` snapshots include `notice` only when the host reports a fault; the default guidance text is removed.

- 53e2971: Split the workbench stylesheet into section files. `@sortedyuan/web-ui/styles.css` now loads them with CSS `@import`, so bundlers and servers that read this entry must resolve the sibling files in the package's `assets` directory. The `/app.css` asset served by `@sortedyuan/web-ui/assets` remains one concatenated stylesheet with the same effective styles.
- Updated dependencies [e505957, 042f59d, c48fd1f, a3d720f, c496a0f]
  - @sortedyuan/ui-client@0.5.0

## 0.4.0

### Minor Changes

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

- 886bfa6: Track browser synchronization, Web UI reads and actions, and terminal completion work through shutdown. Surface background errors through the owning connection or interface, and explicitly handle all transcript event variants.

  Breaking change: `UiClient.disconnect()` and the cleanup function returned by `mountWebUI()` now return `Promise<void>`. Transcript reader, inspector, and workspace UI `dispose()` methods also return promises. `TerminalIO.close()` permits `Promise<void>`, and the Node terminal adapter waits for completion providers when closing. Await these cleanup methods before releasing their owners; synchronous custom `TerminalIO.close()` implementations remain supported.

  Navigation `dispose()` is also asynchronous, and custom navigation cleanup callbacks may return `Promise<void>`; the shell waits for them during cleanup.

### Patch Changes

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

- Updated dependencies [495b234]
- Updated dependencies [886bfa6]
  - @sortedyuan/ui-client@0.4.0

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
  - @sortedyuan/ui-client@0.3.0

## 0.2.4

### Patch Changes

- @sortedyuan/ui-client@0.2.4

## 0.2.3

### Patch Changes

- Update the `@sortedyuan/ui-client` dependency to `0.2.3`.

## 0.2.2

### Patch Changes

- @sortedyuan/ui-client@0.2.2

## 0.2.1

### Patch Changes

- @sortedyuan/ui-client@0.2.1

## 0.2.0

### Minor Changes

- 02789c6: Add MaybeClaw administrator password configuration with automatic salted hash storage
  and expiring logins. Add an optional Web UI authentication interface for product-owned
  password login and logout, preserving existing token and launcher integrations.
- 8df2b63: Add the Node-only application/git-workspace entry point for project Git checkpoints, coordinated request commits, persistent worktree management and reviewed file restoration. Add shared workspace status, reply fork and checkpoint diff data to UI hosts and clients, with keyboard history and diff components for terminal applications.
- c98ec03: MaybeCode 的两个终端界面支持 `/web`，自动打开浏览器并连接当前工作区与 Session。
  终端和 Web 共享执行状态及审批，退出终端时关闭 Web 服务。

  共享 UI 支持独立事件订阅、由外部宿主管理 controller 生命周期，以及短时有效的
  一次性浏览器连接凭据。浏览器自动兑换控制令牌，并在兑换前清除 URL fragment。

- 2a44905: Preserve ordered image replies from OpenAI Responses and expose reusable raster
  attachment validation, storage and reading. Terminal views support Kitty/iTerm2
  graphics and saved-file information; Web UI provides session-scoped authenticated
  image access, viewing and downloads. Hosts can supply custom media readers.
  Existing text-only consumers remain compatible.
- 02789c6: Expose optional host status badges in UI snapshots and render them in the fixed
  Web UI header, including on narrow screens. Add the MaybeCode permissionMode
  configuration schema for default approvals and opt-in YOLO auto-approval.
  The line-oriented terminal can update an active prompt while preserving its
  input and cursor, allowing connected views to keep status indicators current.

  MaybeCode supports --yolo, --no-yolo and /yolo [on|off|status], preserves explicit
  policy denials, and displays the current mode in terminal and Web UI sessions.
  The bare /yolo command enables the mode; /yolo status reports it without changes.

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

- 095f958: WebUI 侧栏支持确认删除其它会话。垃圾桶图标在鼠标悬停或键盘聚焦时显示，
  触屏设备保持显示。当前会话禁止删除。执行或等待 MCP 交互期间禁用会话切换、
  新建和删除。

  确认等主操作按钮在悬停时保持主题背景色和清晰文字。

  兼容性变更：会话页面跟随宿主当前会话，UiClient.select(id) 执行 session.activate，
  selectedId 与 activeId 相同。终端和多个页面同步显示会话切换。客户端和宿主需要
  同步升级；程序调用方通过 select(id) 切换会话，通过 history/field API 读取历史。
  session.delete 使用 targetId 指定删除对象，并要求 expectedActiveId 校验当前会话。
  任务页面保留独立选择。

- 396ffb8: MaybeCode Web UI 支持共享斜杠命令及补全、effort、默认模型、会话管理、
  Skills、MCP、恢复处置和确认退出宿主。MCP 表单、review 和 URL 交互可在
  Web 或 TUI 完成，独立 Web 启动同样启用交互。

  /web 命令使用英文描述，与其它斜杠命令保持一致。

  共享 UI 增加命令结果、操作按钮、补全和交互协议。命令等待期间可以读取状态、
  提交交互响应和取消操作；命令输出及交互内容保存在页面内存中。

- 02789c6: Add typed sidebar navigation groups and lifecycle interfaces (`WebUiNavigationItem`, `WebUiNavigationGroup`, `WebUiNavigationLifecycle`, `WebUiNavigation`, `createNavigation`) to `WebUiOptions`, supporting custom icons, titles, badges, disabled predicates, and actions without direct DOM manipulation. Add `onNew` and `newLabel` callback hooks with typed context to customize the primary session/task creation action.

  Enhance reading workbench responsiveness by avoiding layout measurements during active streaming following mode. Track block signature changes and approval mutations across snapshot updates to reliably trigger unread indicators even for equal-length content modifications. Clean up named scroll event listeners and cancel pending restore animation frames on teardown.

  Improve responsive layouts and accessibility across 320 px, 390 px, 768 px, and 1440 px viewports. Provide an accessible mobile backdrop overlay (`.mobile-backdrop`) that blocks interaction with the main content. Apply `inert` and `aria-hidden` attributes to collapsed drawers, restore keyboard focus to trigger buttons on Escape or overlay dismissal, and provide explicit dialog titles.

### Patch Changes

- 422e404: Add trusted Tool.workspaceEffect metadata, an approved-tool execution check, deferred
  Git workspace initialization, and lightweight repository summaries. Delegated Agents
  can share the host's execution check. Built-in file readers and session coordination
  tools declare that they preserve workspace files.

  MaybeCode prepares checkpoints immediately before the first approved modifying tool
  in each request, sharing preparation across main and delegated Agents and retaining
  the lease through Goal verification. Startup and read-only requests leave Git state
  unchanged. Each modifying request saves existing user edits before accepting tool writes.

- 78bde1d: `UiSnapshot` 增加可选的 `resourcesVersion`。资源成员、分页顺序或搜索文本变化时，
  Web UI 保留搜索条件及已加载页数，重新读取资源列表。支持完整目录中的新增、删除和重命名。
- 93ab677: Show the message composer send action while a host with explicit UI controls is
  idle, and show cancellation during an active operation only when the host
  advertises its configured cancel command. Keep MaybeCode Run and interaction
  activity and MaybeClaw queued, running, waiting, and cancelling tasks reflected
  in their host controls so connected pages update the composer consistently.

  Check slash commands and ordinary messages against their respective host
  commands. Keep supported input available during active execution alongside the
  cancel action, including run control commands and replacement messages.

- Updated dependencies [02789c6]
- Updated dependencies [88e7d69]
- Updated dependencies [8df2b63]
- Updated dependencies [c98ec03]
- Updated dependencies [2a44905]
- Updated dependencies [02789c6]
- Updated dependencies [5d3b04a]
- Updated dependencies [78bde1d]
- Updated dependencies [63f68e5]
- Updated dependencies [02789c6]
- Updated dependencies [095f958]
- Updated dependencies [396ffb8]
  - @sortedyuan/ui-client@0.2.0

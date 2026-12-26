# @sortedyuan/tui

## 0.5.0

### Minor Changes

- c48fd1f: Add native-scrollback `InlineRenderer` (`createTuiRenderer`, `maybecode --ui inline`), streaming tail-healing Markdown, zero-dependency syntax and intra-line diff highlighting, smart paste folding, `@file#start-end` mentions, persistent editor history, image attachment chips, collapsible exploration tool groups, `Spinner`, `StatusBar`, and `DEFAULT_LIGHT_THEME` (`/theme`) to `@sortedyuan/tui` and MaybeCode; add encode-once bounded per-client `SseEventFeed` and optional `estimatedCostUsd`, multimodal image `attachments`, and approval denial `feedback` to `@sortedyuan/ui-client`; upgrade `@sortedyuan/web-ui` with full GFM + syntax highlighting, unified/side-by-side diff with PR-style inline review comments, image paste/drop/picker uploads, `@` file autocomplete, client-side Markdown/sanitized JSON export, and Web Locks cross-tab notification deduplication (plus in-app desktop onboarding, image drop, and Multi-Agent Inbox in `apps/maybecode-desktop`); and add headless `maybecode run` / `-p` / stdin / JSONL / `--worktree`, `maybecode acp` stdio JSON-RPC server, `/mode` & `/plan`, `/btw`, `/queue`, custom `.may/commands/*.md` templates, and `/export [--sanitize]` to `@sortedyuan/maybecode`.
- 963cd20: **Breaking:** `TranscriptStore` projects tool presentation metadata through an injectable `ToolPresentationProjector`, and coding change previews are decoded by the standard coding projector in `@sortedyuan/tui/tool-renderers`. `ToolTranscriptItem.presentation` replaces `preview` and `renamePreviews`, and `TranscriptStore.attachToolPresentation()` replaces `appendChangePreview()`.

  Migration: read change and rename previews with `readCodingToolPresentation(item)`, and replace `store.appendChangePreview(runId, step, toolCallId, preview)` with `store.attachToolPresentation(runId, step, toolCallId, codingChangePresentation(preview))`. Pass `toolPresentationProjector` to `new TranscriptStore()` to display another presentation format. MaybeCode uses the new interface; its terminal output is unchanged.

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

- 042f59d: Breaking SDK changes for the next 0.x minor release.

  - Install `@sortedyuan/config`, `@sortedyuan/git-workspace`, `@sortedyuan/goals`, or `@sortedyuan/history-memory` for the corresponding former May subpaths. Import the schema from `@sortedyuan/config/schema` and the goal plugin from `@sortedyuan/goals/plugin`. Import the built-in plugins from `@sortedyuan/may/plugin/built-ins`, the model summarizer from `@sortedyuan/may/context`, and the Session catalog from `@sortedyuan/may/session`. The protected-rule helpers for coding tools are in `@sortedyuan/coding-tools`.
  - Pass options to `AgentApplication.open()` and MaybeCode application initialization under `session`, `runtime`, `context`, `permissions`, `plugins`, and `tracing`. For example, move `store` to `session.store`, `model` to `runtime.model`, `permissionPolicy` to `permissions.permissionPolicy`, and the plugin list to `plugins.items`. MaybeCode controller consumers should call operations through `git`, `mcp`, `models`, `goals`, `followUps`, `skills`, or `delegation` as appropriate.
  - Use `Delegation*` and `Subagent*` names from Coordination, including `DelegationConfigError`, `DelegationRequestRun`, and `DelegationRun`. Supply a data directory and optional host messages or agent identity when embedding delegation. For hosts with persisted delegation state, preserve the configured agent version when opening existing sessions. MCP OAuth hosts can supply `loginHint` for their own authorization flow.
  - Catch `MayError`, `ProviderError`, or `LspError` for domain-level error handling. Concrete errors keep their domain class, and typed codes and causes are available through the corresponding error classes.
  - Use `CHANGE_PREVIEW_PRESENTATION_KIND`, `CHANGE_PREVIEW_PRESENTATION_VERSION`, and `LSP_RENAME_PREVIEW_PRESENTATION_KIND` for the canonical `may.change-preview` and `may.lsp-rename-preview` presentation kinds. Readers recognize saved records with the corresponding `maybecode.*` kinds. The history-memory plugin defaults to `may.history-memory.notes`, reads saved `maybecode.context-notes` records, and accepts a custom `stateKey`.

- c7967a4: Show an empty file changes view for read-only runs and Sessions with no checkpoints. Both viewers omit the version comparison when no versions are available. Unavailable Git comparisons report the reason in MaybeCode.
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

- Updated dependencies [e505957, 42a2876, c48fd1f, 963cd20, d6030ba, ef9bed8, 042f59d, f59d1f0, a3d720f, ad3ce03, 009f792, 0c833a8, c496a0f]
  - @sortedyuan/may@0.3.0
  - @sortedyuan/media@0.4.2
  - @sortedyuan/coding-tools@0.5.0
  - @sortedyuan/ui-client@0.5.0

## 0.4.0

### Minor Changes

- 886bfa6: Track browser synchronization, Web UI reads and actions, and terminal completion work through shutdown. Surface background errors through the owning connection or interface, and explicitly handle all transcript event variants.

  Breaking change: `UiClient.disconnect()` and the cleanup function returned by `mountWebUI()` now return `Promise<void>`. Transcript reader, inspector, and workspace UI `dispose()` methods also return promises. `TerminalIO.close()` permits `Promise<void>`, and the Node terminal adapter waits for completion providers when closing. Await these cleanup methods before releasing their owners; synchronous custom `TerminalIO.close()` implementations remain supported.

  Navigation `dispose()` is also asynchronous, and custom navigation cleanup callbacks may return `Promise<void>`; the shell waits for them during cleanup.

### Patch Changes

- Updated dependencies [886bfa6]
- Updated dependencies [9a95d38]
- Updated dependencies [495b234]
- Updated dependencies [886bfa6]
- Updated dependencies [9a95d38]
- Updated dependencies [ba426cf]
- Updated dependencies [886bfa6]
- Updated dependencies [886bfa6]
  - @sortedyuan/may@0.2.0
  - @sortedyuan/media@0.4.1
  - @sortedyuan/coding-tools@0.4.0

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

- 1dd118f: Add English first-run setup to MaybeCode when its configuration file is missing in an interactive terminal. Guide users through provider, credentials, model settings, optional live connection verification, and saving before continuing into the selected UI. Preserve existing configuration files and report noninteractive setup instructions.

  Add password input to `TerminalIO.question` with hidden characters and isolated input history in interactive terminals.

  Add `createMayConfig` for validated, coordinated creation of complete configuration files without replacing an existing destination. Publishing requires storage with hard-link support.

- 2724da0: Support pressing Esc to return to the previous individual question throughout first-run setup,
  including custom protocols, credentials, and advanced model settings. Keep the
  wizard on one terminal screen while switching between menus and text inputs.

  Add an optional onEscape callback to TerminalIO.question for ordinary and password
  input, allowing applications to cancel the current question through its signal.

- c23ff33: Add shared Session transcript reading for user input, recovery findings, and delivered steering. Web history, search, full-field reads, and retained TUI history preserve these messages and execution outcomes consistently.

  Breaking: TUI tool items now include denied, not-started, and unknown statuses, and assistant items include interrupted. Update exhaustive custom renderers to handle these states.

  Validate ApplicationUiHost commands directly from current execution and ownership state. Presentation reads leave commands available, and host shutdown settles accepted work while rejecting later commands.

### Patch Changes

- Updated dependencies [437b090]
- Updated dependencies [c23ff33]
- Updated dependencies [437b090]
- Updated dependencies [1dd118f]
- Updated dependencies [c23ff33]
- Updated dependencies [c23ff33]
- Updated dependencies [c23ff33]
  - @sortedyuan/may@0.1.0
  - @sortedyuan/coding-tools@0.3.0
  - @sortedyuan/media@0.4.0

## 0.2.4

### Patch Changes

- Updated dependencies
  - @sortedyuan/session@0.5.0
  - @sortedyuan/media@0.3.2

## 0.2.3

### Patch Changes

- Updated dependencies [941b411]
  - @sortedyuan/session@0.4.0
  - @sortedyuan/media@0.3.1

## 0.2.2

### Patch Changes

- Updated dependencies [749fadc]
- Updated dependencies [749fadc]
  - @sortedyuan/media@0.3.0
  - @sortedyuan/session@0.3.0

## 0.2.1

### Patch Changes

- Updated dependencies [92fc3b9]
  - @sortedyuan/permissions@0.2.1

## 0.2.0

### Minor Changes

- 6a0bcd3: Add optional continuation indentation to Text and preserve RGB colors and combined ANSI styles when wrapping. Transcript notices retain indentation on continuation lines while selection copies the original text.
- 40dda8b: 增加 TranscriptStore.latestReply、TranscriptView.revealLatestReply、
  TranscriptView.latestReplyAnchor 和 ScrollView.scrollToAnchor，支持将当前轮次
  已经完成的最终回复正文开头显示在顶部，并保持阅读位置。支持历史会话恢复，
  明确保留选中回复的完整正文，支持超过通常滚动缓冲区长度的回复。
- 8df2b63: Add the Node-only application/git-workspace entry point for project Git checkpoints, coordinated request commits, persistent worktree management and reviewed file restoration. Add shared workspace status, reply fork and checkpoint diff data to UI hosts and clients, with keyboard history and diff components for terminal applications.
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

- 34b2532: 新增 `renderMarkdownExcerpt`，将 Markdown 转换为保留标题文字、列表、代码和链接的纯文本节选，支持可见字符数量与逻辑行数限制，并使用完整的 Unicode 字符和省略号表示截断。
- 296080a: Support Sixel image previews in retained and readline terminals, including
  Windows Terminal capability and cell-size queries. Resize previews to the
  available cells, preserve text input while processing terminal reports, and
  clear or redraw images when their viewport changes. Export TerminalImageSupport
  and cell-size options for reusable terminal integrations. Add Sixel encoding,
  image resizing, image-q palette generation and ANSI response parsing dependencies. Preserve pixel positions
  and cached source data by encoding an independent pixel buffer.
- 63f68e5: Breaking change: package names use the `@sortedyuan` npm scope. Update dependency
  names, imports, pnpm filters, and configured module specifiers from `@may/` to
  `@sortedyuan/`, then reinstall dependencies. MaybeCode provides the `maybecode`
  command and its headless API through `@sortedyuan/maybecode`.

  Plugin IDs, saved Session data, configuration locations, and the Anthropic message
  state format retain their existing identities. OpenTelemetry instrumentation
  uses `@sortedyuan/observability`; update filters that select instrumentation by name.

  The TUI package includes the PNG declarations required by its image dependency,
  so consumers can type-check installed declarations with `skipLibCheck: false`.

- 02789c6: Display delivered steering messages consistently in live transcripts and restored
  Session history, preserving FIFO order and stable message identities. Include
  complete steering text in Web history search and field reads while retaining
  bounded snapshot previews.
- 40dda8b: NodeTerminalDriver 在全屏界面启用鼠标报告，通过 tty-events 处理鼠标输入，
  并发送 wheelup、wheeldown KeyStroke。ScrollView 支持每次滚动三行。
  退出全屏界面时关闭鼠标报告。
- 81d6852: Add reusable mouse text selection, clipboard adapters, semantic component
  bindings, pointer routing and selection-aware editing. Preserve text positions
  through wrapping, conversation updates and resizing. Add clipboardy for local
  clipboard access, diff for stable selection positions during Markdown updates,
  and explicit OSC 52 output for remote terminals.

  Breaking: Editor Ctrl+A selects all text; use Home for the logical line start.
  Consumed boundary navigation now returns true even when the position is unchanged.
  Runtime disposes its root when stopped or replaced. Hosts should make dispose
  idempotent and use handleKeyResult to distinguish consumption from redraw.

  MaybeCode's private application uses Ctrl+G as its default leader and reserves
  Ctrl+X for cutting selected input. Update existing shortcut habits or configure
  MAY_TUI_LEADER; MAY_CLIPBOARD controls clipboard access. Ctrl+C copies selected
  text and interrupts only when there is no active selection.

  MaybeCode leader sequences wait until completion or cancellation without a time
  limit. Keymap accepts chordTimeoutMs: null for this policy. Scroll anchoring uses
  nonempty text ranges so repeated redraws preserve the reading position.

### Patch Changes

- 422e404: Add trusted Tool.workspaceEffect metadata, an approved-tool execution check, deferred
  Git workspace initialization, and lightweight repository summaries. Delegated Agents
  can share the host's execution check. Built-in file readers and session coordination
  tools declare that they preserve workspace files.

  MaybeCode prepares checkpoints immediately before the first approved modifying tool
  in each request, sharing preparation across main and delegated Agents and retaining
  the lease through Goal verification. Startup and read-only requests leave Git state
  unchanged. Each modifying request saves existing user edits before accepting tool writes.

- e3736f6: 加快 MaybeCode 启动：CLI 使用按功能加载的 JavaScript 打包文件，图片处理和 Web 服务在使用时加载。Git 初始化合并仓库身份与操作状态查询，并在 checkpoint 操作内复用状态结果，保留初始 checkpoint 和写入前检查。
- 3118666: `NodeTerminalDriver` 将独立 LF 输入识别为 `Ctrl+J`，支持应用绑定换行操作。
  CR 输入继续识别为 `Enter`，bracketed paste 中的换行保留为粘贴文字。
- Updated dependencies [c8c14c7]
- Updated dependencies [0dc3f68]
- Updated dependencies [b3980fd]
- Updated dependencies [88e7d69]
- Updated dependencies [1e9bdfc]
- Updated dependencies [8df2b63]
- Updated dependencies [02789c6]
- Updated dependencies [422e404]
- Updated dependencies [e3736f6]
- Updated dependencies [88e7d69]
- Updated dependencies [88e7d69]
- Updated dependencies [2a44905]
- Updated dependencies [5d3b04a]
- Updated dependencies [0dc3f68]
- Updated dependencies [78bde1d]
- Updated dependencies [89bcd8d]
- Updated dependencies [0dc3f68]
- Updated dependencies [63f68e5]
- Updated dependencies [cefc5e9]
- Updated dependencies [81d6852]
- Updated dependencies [88e7d69]
  - @sortedyuan/coding-tools@0.2.0
  - @sortedyuan/session@0.2.0
  - @sortedyuan/core@0.2.0
  - @sortedyuan/media@0.2.0
  - @sortedyuan/permissions@0.2.0
  - @sortedyuan/keybindings@0.2.0

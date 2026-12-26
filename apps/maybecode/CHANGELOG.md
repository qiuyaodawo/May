# @sortedyuan/maybecode

## 0.6.0

### Minor Changes

- ef9bed8: Let the main Agent reserve time, model calls and tokens for finishing its work.
  With a time reserve, child shell commands now leave time for cleanup before the Run deadline.
  Inspect shared capacity, task usage and partial findings during delegation.
  Optionally run and cancel background children. Interrupted operations with
  uncertain effects now identify the tasks requiring verification before recovery.
  Child Runs now identify delivery reserves for time, calls and tokens with separate error codes.
  Check each delegation batch against the shared budget before creating children.
  Protect first calls and parent continuations from concurrent spending. When a
  batch cannot fit, the parent receives a tool error and can finish directly.
- ea91c8c: Add `deepseek-responses` and `deepseek-messages` for DeepSeek and compatible gateways. The DeepSeek Chat preset now defaults to `deepseek-flash` and supports JSON objects and image tool results. Responses handles plaintext reasoning and sends the current `reasoning.summary` field for OpenAI summaries.

  **Breaking TypeScript change:** When reading an `OpenAICompatibleMessage` with role `tool`, check `typeof message.content === "string"` before using string methods. Image-enabled dialects can return an array of content parts.

- ef9bed8: Expose remaining Run limits to model hooks. MaybeCode supports a configurable main step ceiling in ACP and settings. It shortens repeated large tool outputs and reserves the delivery window after the first step by rejecting new delegations and background shell starts. Set `apps.maybecode.budgetAwareness` to `false` to disable these changes to model requests and tool availability. Set `apps.maybecode.delivery` to `false` to disable incremental delivery instructions and in-memory snapshots of workspace text files.
- 009f792: Discover OpenRouter reasoning efforts and defaults. When a configured gateway lacks native effort metadata, try its same-origin OpenAI-compatible model list. Share catalog requests across profiles with identical URLs and authentication.

  **Breaking change:** Reasoning effort lists no longer fall back to hardcoded model names. For offline effort switching, declare `models.<profile>.capabilities.reasoning` with `efforts` and an optional `defaultEffort`. Model IDs must match the catalog exactly.

- 042f59d: Breaking SDK changes for the next 0.x minor release.

  - Install `@sortedyuan/config`, `@sortedyuan/git-workspace`, `@sortedyuan/goals`, or `@sortedyuan/history-memory` for the corresponding former May subpaths. Import the schema from `@sortedyuan/config/schema` and the goal plugin from `@sortedyuan/goals/plugin`. Import the built-in plugins from `@sortedyuan/may/plugin/built-ins`, the model summarizer from `@sortedyuan/may/context`, and the Session catalog from `@sortedyuan/may/session`. The protected-rule helpers for coding tools are in `@sortedyuan/coding-tools`.
  - Pass options to `AgentApplication.open()` and MaybeCode application initialization under `session`, `runtime`, `context`, `permissions`, `plugins`, and `tracing`. For example, move `store` to `session.store`, `model` to `runtime.model`, `permissionPolicy` to `permissions.permissionPolicy`, and the plugin list to `plugins.items`. MaybeCode controller consumers should call operations through `git`, `mcp`, `models`, `goals`, `followUps`, `skills`, or `delegation` as appropriate.
  - Use `Delegation*` and `Subagent*` names from Coordination, including `DelegationConfigError`, `DelegationRequestRun`, and `DelegationRun`. Supply a data directory and optional host messages or agent identity when embedding delegation. For hosts with persisted delegation state, preserve the configured agent version when opening existing sessions. MCP OAuth hosts can supply `loginHint` for their own authorization flow.
  - Catch `MayError`, `ProviderError`, or `LspError` for domain-level error handling. Concrete errors keep their domain class, and typed codes and causes are available through the corresponding error classes.
  - Use `CHANGE_PREVIEW_PRESENTATION_KIND`, `CHANGE_PREVIEW_PRESENTATION_VERSION`, and `LSP_RENAME_PREVIEW_PRESENTATION_KIND` for the canonical `may.change-preview` and `may.lsp-rename-preview` presentation kinds. Readers recognize saved records with the corresponding `maybecode.*` kinds. The history-memory plugin defaults to `may.history-memory.notes`, reads saved `maybecode.context-notes` records, and accepts a custom `stateKey`.

- 963cd20: Add server and host web-search configuration with model-aware tool selection and search usage reporting. Add explicitly configured language servers, seven LSP tools, edit/write diagnostics, rename approval previews, and /lsp status and restart commands. Share registered tools with sub-Agent roles and use independent managers for team worktrees.
- c48fd1f: Add native-scrollback `InlineRenderer` (`createTuiRenderer`, `maybecode --ui inline`), streaming tail-healing Markdown, zero-dependency syntax and intra-line diff highlighting, smart paste folding, `@file#start-end` mentions, persistent editor history, image attachment chips, collapsible exploration tool groups, `Spinner`, `StatusBar`, and `DEFAULT_LIGHT_THEME` (`/theme`) to `@sortedyuan/tui` and MaybeCode; add encode-once bounded per-client `SseEventFeed` and optional `estimatedCostUsd`, multimodal image `attachments`, and approval denial `feedback` to `@sortedyuan/ui-client`; upgrade `@sortedyuan/web-ui` with full GFM + syntax highlighting, unified/side-by-side diff with PR-style inline review comments, image paste/drop/picker uploads, `@` file autocomplete, client-side Markdown/sanitized JSON export, and Web Locks cross-tab notification deduplication (plus in-app desktop onboarding, image drop, and Multi-Agent Inbox in `apps/maybecode-desktop`); and add headless `maybecode run` / `-p` / stdin / JSONL / `--worktree`, `maybecode acp` stdio JSON-RPC server, `/mode` & `/plan`, `/btw`, `/queue`, custom `.may/commands/*.md` templates, and `/export [--sanitize]` to `@sortedyuan/maybecode`.
- a3d720f: Redesign the shared Web UI workbench into a monochrome engineering workbench (explicit light/dark/system appearance toggle, accessible borderless composer dropdowns, full-width left-aligned transcript stream, draggable sidebar and details panel widths, compact single-row tool cards with execution duration badges, context usage ring indicator, wide split-pane diff viewer with dual line-number gutters, and optional `sidebarHeader`/`sidebarFooterActions` shell slots), add `UiContextUsage` and tool timing metadata to `@sortedyuan/ui-client`, add `--ready-json` structured host startup mode to `maybecode --ui web`, and introduce the single-sidebar local-first Electron desktop client (`apps/maybecode-desktop`).
- 009f792: Discover limits, input and output modalities, tool support, structured output, reasoning settings, request parameters, service tiers and native endpoints for configured models. MaybeCode loads the selected model's metadata before computing its Context budget. Catalog rates now inform cost estimates, including cache reads, writes and long prompts.

  Preflight can reject requests that exceed advertised limits or conflict with explicit capability flags. Use model profile capability overrides for inaccurate gateway metadata and configure token prices when the gateway uses different billing rules.

- ef9bed8: Add a Run-scoped background shell tool with incremental bounded output, polling, resource snapshots and cancellation. MaybeCode exposes it to the main agent with the default workspace tools and permission policy. Foreground shell timeouts now report partial output.
- ff8cb19: Guide agents to choose between working alone, parallel assignments and staged delegation. The built-in worker can now exchange messages with active siblings and resume when no reply is possible. Custom roles must opt in with `messaging: true`. Select `guidance: "baseline"` for the earlier delegation guidance.
- ef9bed8: Set `maxSteps: null` to remove the host step ceiling while keeping explicit Run limits. Existing defaults are unchanged. Consumers of the experimental budget progress hook should handle an absent `remaining.steps` when no ceiling applies.

  Configure child soft budgets and wait policies in MaybeCode. A child can submit a partial result, continue in the same Session after verification, and return its evidence before its hard limit. The main Agent can inspect spendable capacity, compare approaches and stop redundant work. A staged child cancelled by its parent lets an outstanding model call settle without starting new tools. Budget stops retain a `limitedBy` reason in durable outcome inspection. The final main model request with budget awareness enabled accepts only a text answer.

  Workers can exchange authorized sibling messages at the delegation depth limit. Waiting for a message releases the execution slot and reserves capacity for one model call on wakeup. Parents using staged delivery can still send instructions to their own children when sibling messaging is disabled.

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

- 963cd20: **Breaking:** `TranscriptStore` projects tool presentation metadata through an injectable `ToolPresentationProjector`, and coding change previews are decoded by the standard coding projector in `@sortedyuan/tui/tool-renderers`. `ToolTranscriptItem.presentation` replaces `preview` and `renamePreviews`, and `TranscriptStore.attachToolPresentation()` replaces `appendChangePreview()`.

  Migration: read change and rename previews with `readCodingToolPresentation(item)`, and replace `store.appendChangePreview(runId, step, toolCallId, preview)` with `store.attachToolPresentation(runId, step, toolCallId, codingChangePresentation(preview))`. Pass `toolPresentationProjector` to `new TranscriptStore()` to display another presentation format. MaybeCode uses the new interface; its terminal output is unchanged.

- Updated dependencies [ef9bed8, e505957, 42a2876, c48fd1f, 963cd20, d6030ba, ea91c8c, 009f792, 042f59d, f59d1f0, ad3ce03, a3d720f, c7967a4, 0c833a8, ff8cb19, 789df81, ab73dd2, c496a0f, 53e2971, 9127904, 5009ad7]
  - @sortedyuan/coordination@0.7.0
  - @sortedyuan/may@0.3.0
  - @sortedyuan/providers@0.5.0
  - @sortedyuan/observability@0.3.2
  - @sortedyuan/mcp@0.5.0
  - @sortedyuan/coding-tools@0.5.0
  - @sortedyuan/lsp-tools@0.1.0
  - @sortedyuan/ui-client@0.5.0
  - @sortedyuan/tui@0.5.0
  - @sortedyuan/web-ui@0.5.0
  - @sortedyuan/config@0.4.0
  - @sortedyuan/git-workspace@0.2.0
  - @sortedyuan/goals@0.2.0
  - @sortedyuan/history-memory@0.2.0

## 0.5.0

### Minor Changes

- 886bfa6: Add Anthropic automatic prompt caching with configurable TTL and instruction cache breakpoints. Provider and model options support promptCaching, including false to disable caching. MaybeCode enables five-minute caching and instruction breakpoints by default for Anthropic models.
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

- 886bfa6: Add bounded workspace glob and grep tools, HTTP/HTTPS text fetching with address
  validation and network approvals, and configurable host or Docker execution shared
  by coding tools, delegated agents, and team checks. Document execution prerequisites,
  configuration, and the installed MaybeCode workflow in English and Simplified Chinese.

### Patch Changes

- 886bfa6: Track background steering, cancellation, event forwarding, UI actions, and resource watches through application shutdown. Propagate background failures to application callers and wait for terminal and web resource cleanup before returning.
- 9a95d38: MaybeCode keeps a newly created Session on exit when it holds a goal, so a goal that was started or paused before its first Run can be resumed later. `@sortedyuan/may/goals` exports `GOAL_STATE_KEY`, the Session state key that stores the current goal.
- Updated dependencies [886bfa6]
- Updated dependencies [9a95d38]
- Updated dependencies [495b234]
- Updated dependencies [9a95d38]
- Updated dependencies [886bfa6]
- Updated dependencies [886bfa6]
- Updated dependencies [9a95d38]
- Updated dependencies [886bfa6]
- Updated dependencies [ba426cf]
- Updated dependencies [04c17db]
- Updated dependencies [f3709c4]
- Updated dependencies [886bfa6]
- Updated dependencies [886bfa6]
  - @sortedyuan/providers@0.4.0
  - @sortedyuan/may@0.2.0
  - @sortedyuan/coordination@0.6.0
  - @sortedyuan/mcp@0.4.0
  - @sortedyuan/web-ui@0.4.0
  - @sortedyuan/ui-client@0.4.0
  - @sortedyuan/tui@0.4.0
  - @sortedyuan/media@0.4.1
  - @sortedyuan/observability@0.3.1
  - @sortedyuan/coding-tools@0.4.0

## 0.4.0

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

### Patch Changes

- 2724da0: Support pressing Esc to return to the previous individual question throughout first-run setup,
  including custom protocols, credentials, and advanced model settings. Keep the
  wizard on one terminal screen while switching between menus and text inputs.

  Add an optional onEscape callback to TerminalIO.question for ordinary and password
  input, allowing applications to cancel the current question through its signal.

- c23ff33: Provide shared local file access, writer ownership and durable replacement through
  the `@sortedyuan/may/storage` entry. Configuration, media, MCP and
  delivery reuse this storage module. Session's file
  subpaths reexport the same functions and retain shared lock state and behavior.
- c23ff33: Add shared Session transcript reading for user input, recovery findings, and delivered steering. Web history, search, full-field reads, and retained TUI history preserve these messages and execution outcomes consistently.

  Breaking: TUI tool items now include denied, not-started, and unknown statuses, and assistant items include interrupted. Update exhaustive custom renderers to handle these states.

  Validate ApplicationUiHost commands directly from current execution and ownership state. Presentation reads leave commands available, and host shutdown settles accepted work while rejecting later commands.

- Updated dependencies [437b090]
- Updated dependencies [c23ff33]
- Updated dependencies [437b090]
- Updated dependencies [1dd118f]
- Updated dependencies [2724da0]
- Updated dependencies [c23ff33]
- Updated dependencies [c23ff33]
- Updated dependencies [c23ff33]
  - @sortedyuan/may@0.1.0
  - @sortedyuan/providers@0.3.0
  - @sortedyuan/coordination@0.5.0
  - @sortedyuan/mcp@0.3.0
  - @sortedyuan/observability@0.3.0
  - @sortedyuan/tui@0.3.0
  - @sortedyuan/coding-tools@0.3.0
  - @sortedyuan/media@0.4.0
  - @sortedyuan/ui-client@0.3.0
  - @sortedyuan/web-ui@0.3.0

## 0.3.2

### Patch Changes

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

- Updated dependencies
  - @sortedyuan/plugin-services@0.3.0
  - @sortedyuan/coordination@0.4.0
  - @sortedyuan/session@0.5.0
  - @sortedyuan/application@0.3.2
  - @sortedyuan/plugin-delegation@0.2.4
  - @sortedyuan/plugin-goals@0.2.4
  - @sortedyuan/plugin-history-memory@0.2.4
  - @sortedyuan/plugin-mcp@0.2.4
  - @sortedyuan/plugin-observability@0.2.4
  - @sortedyuan/config@0.3.2
  - @sortedyuan/mcp@0.2.3
  - @sortedyuan/media@0.3.2
  - @sortedyuan/ui-client@0.2.4
  - @sortedyuan/tui@0.2.4
  - @sortedyuan/web-ui@0.2.4
  - @sortedyuan/providers@0.2.3

## 0.3.1

### Patch Changes

- 941b411: Coordinate writer-lock creation and deletion for Team verification and patch application across processes. Include coordinated MCP credential, configuration and Git workspace lock lifecycles. Upgrade all processes sharing data together and retain `.lock.access` and `.lock.access.gate` during use and recovery.
- Updated dependencies [941b411]
  - @sortedyuan/session@0.4.0
  - @sortedyuan/mcp@0.2.2
  - @sortedyuan/application@0.3.1
  - @sortedyuan/config@0.3.1
  - @sortedyuan/coordination@0.3.1
  - @sortedyuan/media@0.3.1
  - @sortedyuan/plugin-services@0.2.3
  - @sortedyuan/plugin-delegation@0.2.3
  - @sortedyuan/plugin-history-memory@0.2.3
  - @sortedyuan/ui-client@0.2.3
  - @sortedyuan/tui@0.2.3
  - @sortedyuan/web-ui@0.2.3
  - @sortedyuan/plugin-mcp@0.2.3
  - @sortedyuan/plugin-goals@0.2.3
  - @sortedyuan/plugin-observability@0.2.3
  - @sortedyuan/providers@0.2.2
  - @sortedyuan/plugin-models@0.2.3
  - @sortedyuan/plugin-permissions@0.2.3
  - @sortedyuan/plugin-runtime@0.2.3
  - @sortedyuan/plugin-skills@0.2.3

## 0.3.0

### Minor Changes

- 749fadc: Coordinate team manifest, status, acceptance, and cancellation file access across processes so concurrent status queries can coexist with team command updates on Windows.

  Breaking change: initial access creates empty `.access` and `.access.gate` coordination files and needs directory write permission. Subsequent readers open both files read-only. To migrate existing records, run `team status <id>` once with directory write permission before granting read-only directory access, and retain both coordination files while the records are in use.

### Patch Changes

- Updated dependencies [749fadc]
- Updated dependencies [749fadc]
- Updated dependencies [749fadc]
- Updated dependencies [749fadc]
  - @sortedyuan/config@0.3.0
  - @sortedyuan/application@0.3.0
  - @sortedyuan/media@0.3.0
  - @sortedyuan/mcp@0.2.1
  - @sortedyuan/coordination@0.3.0
  - @sortedyuan/session@0.3.0
  - @sortedyuan/plugin-delegation@0.2.2
  - @sortedyuan/providers@0.2.1
  - @sortedyuan/plugin-goals@0.2.2
  - @sortedyuan/plugin-history-memory@0.2.2
  - @sortedyuan/plugin-mcp@0.2.2
  - @sortedyuan/plugin-observability@0.2.2
  - @sortedyuan/ui-client@0.2.2
  - @sortedyuan/web-ui@0.2.2
  - @sortedyuan/tui@0.2.2
  - @sortedyuan/plugin-services@0.2.2
  - @sortedyuan/plugin-models@0.2.2
  - @sortedyuan/plugin-permissions@0.2.2
  - @sortedyuan/plugin-runtime@0.2.2
  - @sortedyuan/plugin-skills@0.2.2

## 0.2.1

### Patch Changes

- Updated dependencies [92fc3b9]
  - @sortedyuan/permissions@0.2.1
  - @sortedyuan/observability@0.2.1
  - @sortedyuan/application@0.2.1
  - @sortedyuan/coordination@0.2.1
  - @sortedyuan/plugin-services@0.2.1
  - @sortedyuan/plugin-delegation@0.2.1
  - @sortedyuan/plugin-permissions@0.2.1
  - @sortedyuan/ui-client@0.2.1
  - @sortedyuan/tui@0.2.1
  - @sortedyuan/plugin-observability@0.2.1
  - @sortedyuan/plugin-goals@0.2.1
  - @sortedyuan/plugin-history-memory@0.2.1
  - @sortedyuan/plugin-mcp@0.2.1
  - @sortedyuan/web-ui@0.2.1
  - @sortedyuan/plugin-models@0.2.1
  - @sortedyuan/plugin-runtime@0.2.1
  - @sortedyuan/plugin-skills@0.2.1

## 0.2.0

### Minor Changes

- 6a0bcd3: 新增 `delegationNotifications` 配置及 `/delegations notifications on|off|status` 命令，控制当前进程中的子 Agent 状态通知，默认关闭。设置在 Session 切换后保留，命令不修改配置文件。委派查询显示任务状态、文件、Run 和用量信息。
- a9c8481: Switch models and change reasoning effort through plugin updates within the existing application and Session. Refresh model-dependent services and event subscriptions while preserving conversation history, paused goals, active skills, durable notes, and YOLO approvals. Keep shared MCP resources alive and release application-owned plugin resources during updates.

  Expose `MaybeCodeApplication.updateModel()` and `modelUpdateFailed` for hosts that manage model selection. Failed updates stop new input until a successful model-update retry.

- c98ec03: MaybeCode 的两个终端界面支持 `/web`，自动打开浏览器并连接当前工作区与 Session。
  终端和 Web 共享执行状态及审批，退出终端时关闭 Web 服务。

  共享 UI 支持独立事件订阅、由外部宿主管理 controller 生命周期，以及短时有效的
  一次性浏览器连接凭据。浏览器自动兑换控制令牌，并在兑换前清除 URL fragment。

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

### Patch Changes

- 307cef9: Allow MaybeCode applications to start with custom tools by reading their registered tool catalog once when generating runtime instructions.
- 9056905: Delete unused Sessions created during the current MaybeCode launch on normal exit so they no longer appear in `/resume`. Preserve Sessions with submitted or queued messages or Runs, resumed Sessions, and historical forks.
- e3736f6: 加快 MaybeCode 启动：CLI 使用按功能加载的 JavaScript 打包文件，图片处理和 Web 服务在使用时加载。Git 初始化合并仓库身份与操作状态查询，并在 checkpoint 操作内复用状态结果，保留初始 checkpoint 和写入前检查。
- Updated dependencies [02789c6]
- Updated dependencies [02789c6]
- Updated dependencies [0dc3f68]
- Updated dependencies [02789c6]
- Updated dependencies [c8c14c7]
- Updated dependencies [0dc3f68]
- Updated dependencies [b3980fd]
- Updated dependencies [6a0bcd3]
- Updated dependencies [0dc3f68]
- Updated dependencies [0dc3f68]
- Updated dependencies [88e7d69]
- Updated dependencies [1e9bdfc]
- Updated dependencies [8df2b63]
- Updated dependencies [02789c6]
- Updated dependencies [c8c14c7]
- Updated dependencies [78bde1d]
- Updated dependencies [40dda8b]
- Updated dependencies [02789c6]
- Updated dependencies [8df2b63]
- Updated dependencies [8df2b63]
- Updated dependencies [ef3b26a]
- Updated dependencies [2a44905]
- Updated dependencies [422e404]
- Updated dependencies [02789c6]
- Updated dependencies [e3736f6]
- Updated dependencies [c98ec03]
- Updated dependencies [88e7d69]
- Updated dependencies [88e7d69]
- Updated dependencies [c8c14c7]
- Updated dependencies [2a44905]
- Updated dependencies [02789c6]
- Updated dependencies [5d3b04a]
- Updated dependencies [34b2532]
- Updated dependencies [0dc3f68]
- Updated dependencies [78bde1d]
- Updated dependencies [89bcd8d]
- Updated dependencies [78bde1d]
- Updated dependencies [89bcd8d]
- Updated dependencies [0dc3f68]
- Updated dependencies [296080a]
- Updated dependencies [c8c14c7]
- Updated dependencies [63f68e5]
- Updated dependencies [cefc5e9]
- Updated dependencies [02789c6]
- Updated dependencies [02789c6]
- Updated dependencies [3118666]
- Updated dependencies [40dda8b]
- Updated dependencies [81d6852]
- Updated dependencies [88e7d69]
- Updated dependencies [93ab677]
- Updated dependencies [095f958]
- Updated dependencies [396ffb8]
- Updated dependencies [02789c6]
  - @sortedyuan/config@0.2.0
  - @sortedyuan/web-ui@0.2.0
  - @sortedyuan/application@0.2.0
  - @sortedyuan/ui-client@0.2.0
  - @sortedyuan/coding-tools@0.2.0
  - @sortedyuan/tui@0.2.0
  - @sortedyuan/coordination@0.2.0
  - @sortedyuan/session@0.2.0
  - @sortedyuan/plugin-observability@0.2.0
  - @sortedyuan/plugin-delegation@0.2.0
  - @sortedyuan/plugin@0.2.0
  - @sortedyuan/context@0.2.0
  - @sortedyuan/core@0.2.0
  - @sortedyuan/goal@0.2.0
  - @sortedyuan/observability@0.2.0
  - @sortedyuan/plugin-goals@0.2.0
  - @sortedyuan/providers@0.2.0
  - @sortedyuan/skills@0.2.0
  - @sortedyuan/plugin-history-memory@0.2.0
  - @sortedyuan/media@0.2.0
  - @sortedyuan/permissions@0.2.0
  - @sortedyuan/plugin-services@0.2.0
  - @sortedyuan/plugin-runtime@0.2.0
  - @sortedyuan/plugin-models@0.2.0
  - @sortedyuan/plugin-permissions@0.2.0
  - @sortedyuan/plugin-skills@0.2.0
  - @sortedyuan/plugin-mcp@0.2.0
  - @sortedyuan/keybindings@0.2.0
  - @sortedyuan/mcp@0.2.0

# @sortedyuan/may

## 0.3.0

### Minor Changes

- c48fd1f: Add prompt-cache-friendly incremental instruction tracking (`createIncrementalInstructionTracker`), passive multi-stage context overflow shrink (`EmergencyOverflowShrinkStrategy`), zero-LLM mechanical compaction (`ShakeCompactionStrategy`), and exploratory `context_checkpoint` / `context_rewind` tools under `@sortedyuan/may/context` and `@sortedyuan/may/context/checkpoint`; add runtime safety plugins (`createToolLoopGuardPlugin`, `createToolInputRepairPlugin`, `createSecretObfuscatorPlugin`) under `@sortedyuan/may/core/plugins`; add approval denial `feedback`, declarative permission rules (`createDeclarativePermissionPolicy`), and read-only Plan Mode (`createPlanModePermissionPolicy`) under `@sortedyuan/may/permissions`; add lock-free out-of-repo shadow Git snapshots and two-stage reversible revert (`openShadowGitSnapshotStore`) under `@sortedyuan/may/application/git-workspace`; and add offline model catalog/pricing (`BUILTIN_MODEL_CATALOG`, `resolveModelPricing`), multi-breakpoint `compileCachePolicy`, network-outage retry budgets and compaction retry in `RetryingModel`, `FallbackModel` failover, and loopback empty-API-key support to `@sortedyuan/providers`.
- ef9bed8: Expose remaining Run limits to model hooks. MaybeCode supports a configurable main step ceiling in ACP and settings. It shortens repeated large tool outputs and reserves the delivery window after the first step by rejecting new delegations and background shell starts. Set `apps.maybecode.budgetAwareness` to `false` to disable these changes to model requests and tool availability. Set `apps.maybecode.delivery` to `false` to disable incremental delivery instructions and in-memory snapshots of workspace text files.
- 042f59d: Breaking SDK changes for the next 0.x minor release.

  - Install `@sortedyuan/config`, `@sortedyuan/git-workspace`, `@sortedyuan/goals`, or `@sortedyuan/history-memory` for the corresponding former May subpaths. Import the schema from `@sortedyuan/config/schema` and the goal plugin from `@sortedyuan/goals/plugin`. Import the built-in plugins from `@sortedyuan/may/plugin/built-ins`, the model summarizer from `@sortedyuan/may/context`, and the Session catalog from `@sortedyuan/may/session`. The protected-rule helpers for coding tools are in `@sortedyuan/coding-tools`.
  - Pass options to `AgentApplication.open()` and MaybeCode application initialization under `session`, `runtime`, `context`, `permissions`, `plugins`, and `tracing`. For example, move `store` to `session.store`, `model` to `runtime.model`, `permissionPolicy` to `permissions.permissionPolicy`, and the plugin list to `plugins.items`. MaybeCode controller consumers should call operations through `git`, `mcp`, `models`, `goals`, `followUps`, `skills`, or `delegation` as appropriate.
  - Use `Delegation*` and `Subagent*` names from Coordination, including `DelegationConfigError`, `DelegationRequestRun`, and `DelegationRun`. Supply a data directory and optional host messages or agent identity when embedding delegation. For hosts with persisted delegation state, preserve the configured agent version when opening existing sessions. MCP OAuth hosts can supply `loginHint` for their own authorization flow.
  - Catch `MayError`, `ProviderError`, or `LspError` for domain-level error handling. Concrete errors keep their domain class, and typed codes and causes are available through the corresponding error classes.
  - Use `CHANGE_PREVIEW_PRESENTATION_KIND`, `CHANGE_PREVIEW_PRESENTATION_VERSION`, and `LSP_RENAME_PREVIEW_PRESENTATION_KIND` for the canonical `may.change-preview` and `may.lsp-rename-preview` presentation kinds. Readers recognize saved records with the corresponding `maybecode.*` kinds. The history-memory plugin defaults to `may.history-memory.notes`, reads saved `maybecode.context-notes` records, and accepts a custom `stateKey`.

- f59d1f0: Harden core runtime, config locking, workspace containment, shared budget, and provider retry guardrails:

  - `@sortedyuan/may`: export `resolveMayConfigTargetPath` (`@experimental`) and use it in `loadMayConfig` and `updateDefaultMayModel` so symlinked or aliased config paths share the same lock, atomic target, and directory sync; expose `MayConfigWriteError.replaced` so callers can distinguish post-rename directory sync failures; use a monotonic clock (`performance.now()`) in `RunBudgetMeter` so wall-clock adjustments cannot prematurely trigger `durationMs` exhaustion; break the `core/may.ts` ↔ `core/runtime.ts` runtime circular import; use shared durable writes in `FileSessionCatalog`.
  - `@sortedyuan/maybecode`: when `setDefaultModel()` receives a post-rename directory sync error (`MayConfigWriteError.replaced === true`), update in-memory default model state and emit `model.default.changed` so the UI reflects the already-written config while still reporting the storage sync error.
  - `@sortedyuan/coding-tools`: reject dangling intermediate symbolic links in `resolveWritableWorkspacePath`; normalize absolute paths under a non-canonical/symlinked workspace `cwd` before containment checks; bound POSIX/Windows host process group termination, macOS `/bin/ps` probes, and post-exit host pipe closure with hard timeouts.
  - `@sortedyuan/coordination`: clear settled accounting fields (`estimated`, `exceededReservation`, `usage`, `cost`, `reconciliation`) when `FileSharedBudget` transitions a call to `unknown` or re-settles it, preventing `Invalid shared budget estimate` journal validation failures.
  - `@sortedyuan/providers`: chunk built-in `RetryingModel` sleep timers at `2_147_483_647` ms so delays exceeding the 32-bit Node.js timer limit never overflow to 1 ms while keeping custom `sleep` hooks and config schemas compatible.

- 009f792: Discover limits, input and output modalities, tool support, structured output, reasoning settings, request parameters, service tiers and native endpoints for configured models. MaybeCode loads the selected model's metadata before computing its Context budget. Catalog rates now inform cost estimates, including cache reads, writes and long prompts.

  Preflight can reject requests that exceed advertised limits or conflict with explicit capability flags. Use model profile capability overrides for inaccurate gateway metadata and configure token prices when the gateway uses different billing rules.

- 963cd20: Add server-tool call states, URL citations, original tool arguments, and server-tool update events. Automatically continue paused server interactions with bounded continuation counts and preserve pending state during context management. Include explicit Tool.usage(output) and ToolUsageError receipts in Run totals and budgets, and expose server-search capability fields. Tools report successful usage through the optional usage method and failed usage through ToolUsageError.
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

- 042f59d: Generate new Session identifiers with UUIDs to reduce the risk of collisions. Pass the full identifier returned by May when resuming a Session.

## 0.2.0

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

- 9a95d38: MaybeCode keeps a newly created Session on exit when it holds a goal, so a goal that was started or paused before its first Run can be resumed later. `@sortedyuan/may/goals` exports `GOAL_STATE_KEY`, the Session state key that stores the current goal.
- 886bfa6: Add defineTool with Standard Schema validation and draft-07 input schema conversion. Validation failures expose field paths through ToolInputValidationError. Tool parsing supports asynchronous validation and preserves null and undefined results across MCP execution.

  Migration: callers invoking tool.parse() directly must await its result. Execution adapters await parsing, check cancellation, and freeze the parsed input before execution.

### Patch Changes

- 886bfa6: Keep file-operation cleanup within the caller's operation result. Wait for evaluation process cancellation, MCP subscription and transport cleanup, and delegation request background work before their owners finish closing. Propagate cleanup and delegation cancellation failures to callers.

## 0.1.0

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

- 1dd118f: Add English first-run setup to MaybeCode when its configuration file is missing in an interactive terminal. Guide users through provider, credentials, model settings, optional live connection verification, and saving before continuing into the selected UI. Preserve existing configuration files and report noninteractive setup instructions.

  Add password input to `TerminalIO.question` with hidden characters and isolated input history in interactive terminals.

  Add `createMayConfig` for validated, coordinated creation of complete configuration files without replacing an existing destination. Publishing requires storage with hard-link support.

- c23ff33: Provide shared local file access, writer ownership and durable replacement through
  the `@sortedyuan/may/storage` entry. Configuration, media, MCP and
  delivery reuse this storage module. Session's file
  subpaths reexport the same functions and retain shared lock state and behavior.
- c23ff33: Add shared Session transcript reading for user input, recovery findings, and delivered steering. Web history, search, full-field reads, and retained TUI history preserve these messages and execution outcomes consistently.

  Breaking: TUI tool items now include denied, not-started, and unknown statuses, and assistant items include interrupted. Update exhaustive custom renderers to handle these states.

  Validate ApplicationUiHost commands directly from current execution and ownership state. Presentation reads leave commands available, and host shutdown settles accepted work while rejecting later commands.

- c23ff33: Expose structural contribution registries and separate Application execution,
  history and state service interfaces. Application service views preserve identity
  through plugin replacement and reject access before creation or after closure.

  **Breaking:** `ApplicationAccess.get()` and `GoalsPluginOptions.createAgent` now
  expose `ApplicationFacade`. Type plugin integrations against the required service
  interfaces. Application closing, plugin updates and skill activation belong to
  the host. `services.toolSources.snapshot()` returns `Iterable<Tool>`; consumers
  that need catalog methods can construct a `ToolRegistry` from that iterable.

### Patch Changes

- 437b090: Reject pending Session continuations after runtime closure. Preserve active
  conversation ownership when concurrent adapter calls target the same Session.
  Attached coordination runs enforce both coordinator and host budgets and recover
  later turns using the host's stable initial input identity.

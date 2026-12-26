# @sortedyuan/eval

## 0.5.0

### Minor Changes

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

- 0c833a8: Enable `TCP_NODELAY` on Gateway TCP RPC client sockets to avoid Linux Nagle/Delayed-ACK round-trip stalls and destroy stdio child streams on close; keep bounded termination and shutdown timeout timers referenced while awaited so Node 22 event loops do not exit before timeout settlement.
- Updated dependencies [ef9bed8, e505957, c48fd1f, 963cd20, 042f59d, f59d1f0, 009f792, ff8cb19]
  - @sortedyuan/coordination@0.7.0
  - @sortedyuan/may@0.3.0
  - @sortedyuan/observability@0.3.2

## 0.4.1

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

- 886bfa6: Keep file-operation cleanup within the caller's operation result. Wait for evaluation process cancellation, MCP subscription and transport cleanup, and delegation request background work before their owners finish closing. Propagate cleanup and delegation cancellation failures to callers.
- Updated dependencies [886bfa6]
- Updated dependencies [9a95d38]
- Updated dependencies [495b234]
- Updated dependencies [9a95d38]
- Updated dependencies [886bfa6]
- Updated dependencies [9a95d38]
- Updated dependencies [f3709c4]
- Updated dependencies [886bfa6]
- Updated dependencies [886bfa6]
  - @sortedyuan/may@0.2.0
  - @sortedyuan/coordination@0.6.0
  - @sortedyuan/observability@0.3.1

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

### Patch Changes

- Updated dependencies [437b090]
- Updated dependencies [c23ff33]
- Updated dependencies [437b090]
- Updated dependencies [1dd118f]
- Updated dependencies [c23ff33]
- Updated dependencies [c23ff33]
- Updated dependencies [c23ff33]
  - @sortedyuan/may@0.1.0
  - @sortedyuan/coordination@0.5.0
  - @sortedyuan/observability@0.3.0

## 0.3.3

### Patch Changes

- Updated dependencies
  - @sortedyuan/coordination@0.4.0
  - @sortedyuan/application@0.3.2

## 0.3.2

### Patch Changes

- Updated dependencies [941b411]
  - @sortedyuan/application@0.3.1
  - @sortedyuan/coordination@0.3.1

## 0.3.1

### Patch Changes

- Updated dependencies [749fadc]
- Updated dependencies [749fadc]
  - @sortedyuan/application@0.3.0
  - @sortedyuan/coordination@0.3.0

## 0.3.0

### Minor Changes

- 92fc3b9: Coordinate JSON record reads and atomic replacements across processes with short SQLite transactions, preventing Windows sharing violations during live experiment observation.

  BREAKING: FileEvalStore readers require write access to record directories for the automatically created record-access.sqlite databases. Stop all readers and writers before upgrading them together, grant directory write access, and retain these databases while the store is in use. Existing JSON records retain their format. Lock acquisition is bounded to five seconds.

### Patch Changes

- Updated dependencies [92fc3b9]
  - @sortedyuan/permissions@0.2.1
  - @sortedyuan/observability@0.2.1
  - @sortedyuan/application@0.2.1
  - @sortedyuan/coordination@0.2.1

## 0.2.0

### Minor Changes

- 738144a: Add repeatable Agent evaluation experiments with versioned component registries, independently prepared environments, bounded execution and cleanup, durable trial records, independent evaluators, human grading revisions, evidence retention controls, and configuration comparisons. Public Application and Coordination adapters reuse May execution, telemetry, pricing, permissions, and diagnostics. The private CLI validates trusted suites, runs or resumes experiments, grades trials, and exports reports.
- 63f68e5: Breaking change: package names use the `@sortedyuan` npm scope. Update dependency
  names, imports, pnpm filters, and configured module specifiers from `@may/` to
  `@sortedyuan/`, then reinstall dependencies. MaybeCode provides the `maybecode`
  command and its headless API through `@sortedyuan/maybecode`.

  Plugin IDs, saved Session data, configuration locations, and the Anthropic message
  state format retain their existing identities. OpenTelemetry instrumentation
  uses `@sortedyuan/observability`; update filters that select instrumentation by name.

  The TUI package includes the PNG declarations required by its image dependency,
  so consumers can type-check installed declarations with `skipLibCheck: false`.

### Patch Changes

- Updated dependencies [0dc3f68]
- Updated dependencies [0dc3f68]
- Updated dependencies [88e7d69]
- Updated dependencies [1e9bdfc]
- Updated dependencies [8df2b63]
- Updated dependencies [02789c6]
- Updated dependencies [c8c14c7]
- Updated dependencies [78bde1d]
- Updated dependencies [02789c6]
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
- Updated dependencies [c8c14c7]
- Updated dependencies [63f68e5]
- Updated dependencies [88e7d69]
  - @sortedyuan/application@0.2.0
  - @sortedyuan/coordination@0.2.0
  - @sortedyuan/core@0.2.0
  - @sortedyuan/observability@0.2.0
  - @sortedyuan/permissions@0.2.0

---
"@sortedyuan/may": patch
"@sortedyuan/providers": patch
"@sortedyuan/media": patch
"@sortedyuan/observability": patch
"@sortedyuan/gateway": patch
"@sortedyuan/mcp": patch
"@sortedyuan/coordination": patch
"@sortedyuan/scheduler": patch
"@sortedyuan/eval": patch
"@sortedyuan/coding-tools": patch
"@sortedyuan/lsp-tools": patch
"@sortedyuan/ui-client": patch
"@sortedyuan/tui": patch
"@sortedyuan/web-ui": patch
"@sortedyuan/maybecode": patch
---

Harden security boundaries, process/lifecycle teardown, protocol parsing, and cross-platform reliability across packages and applications:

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

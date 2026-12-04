---
"@sortedyuan/may": minor
"@sortedyuan/providers": minor
"@sortedyuan/coding-tools": minor
"@sortedyuan/coordination": minor
"@sortedyuan/eval": minor
"@sortedyuan/gateway": minor
"@sortedyuan/mcp": patch
"@sortedyuan/media": patch
"@sortedyuan/observability": patch
"@sortedyuan/scheduler": minor
"@sortedyuan/tui": patch
"@sortedyuan/ui-client": minor
"@sortedyuan/lsp-tools": patch
"@sortedyuan/maybecode": patch
---

Share durable file writes, JSONL journals, process cleanup, and service tokens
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

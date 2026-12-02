---
"@sortedyuan/tui": minor
"@sortedyuan/ui-client": minor
"@sortedyuan/web-ui": minor
"@sortedyuan/maybecode": minor
---

Add native-scrollback `InlineRenderer` (`createTuiRenderer`, `maybecode --ui inline`), streaming tail-healing Markdown, zero-dependency syntax and intra-line diff highlighting, smart paste folding, `@file#start-end` mentions, persistent editor history, image attachment chips, collapsible exploration tool groups, `Spinner`, `StatusBar`, and `DEFAULT_LIGHT_THEME` (`/theme`) to `@sortedyuan/tui` and MaybeCode; add encode-once bounded per-client `SseEventFeed` and optional `estimatedCostUsd`, multimodal image `attachments`, and approval denial `feedback` to `@sortedyuan/ui-client`; upgrade `@sortedyuan/web-ui` with full GFM + syntax highlighting, unified/side-by-side diff with PR-style inline review comments, image paste/drop/picker uploads, `@` file autocomplete, client-side Markdown/sanitized JSON export, and Web Locks cross-tab notification deduplication (plus in-app desktop onboarding, image drop, and Multi-Agent Inbox in `apps/maybecode-desktop`); and add headless `maybecode run` / `-p` / stdin / JSONL / `--worktree`, `maybecode acp` stdio JSON-RPC server, `/mode` & `/plan`, `/btw`, `/queue`, custom `.may/commands/*.md` templates, and `/export [--sanitize]` to `@sortedyuan/maybecode`.

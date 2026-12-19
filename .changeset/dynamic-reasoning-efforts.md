---
"@sortedyuan/providers": minor
"@sortedyuan/maybecode": minor
---

Discover OpenRouter reasoning efforts and defaults. When a configured gateway lacks native effort metadata, try its same-origin OpenAI-compatible model list. Share catalog requests across profiles with identical URLs and authentication.

**Breaking change:** Reasoning effort lists no longer fall back to hardcoded model names. For offline effort switching, declare `models.<profile>.capabilities.reasoning` with `efforts` and an optional `defaultEffort`. Model IDs must match the catalog exactly.

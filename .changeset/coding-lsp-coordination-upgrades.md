---
"@sortedyuan/coding-tools": minor
"@sortedyuan/lsp-tools": minor
"@sortedyuan/coordination": minor
---

Upgrade `@sortedyuan/coding-tools` with streaming windowed reads for large files, optional line numbers and content hash anchors, directory listings, image metadata, fuzzy path suggestions, three-level tolerant `edit` matching with LCS line-ending preservation, multi-edit batches, and `missHint` diagnostics, new `delete`/`move`/`apply_patch`/`question`/`todo` tools, grapheme-safe head/tail shell truncation with disk offload, command output minimization (`minimizeShellOutput`), zero-dependency Bash/PowerShell static command and destructive-Git scanning (`scanShellCommand`), and lazy subdirectory instruction discovery (`loadSubdirectoryInstructions`); extend `@sortedyuan/lsp-tools` with `lsp_implementation`, `lsp_code_actions`, `lsp_call_hierarchy`, `lsp_formatting`, optional deferred diagnostics with staleness and deduplication tracking (`takeDeferredDiagnostics`), and textual completeness cross-check warnings; and add `WorktreeTaskWorkspaceManager`, deadlock-free per-stream concurrency limiting (`createStreamConcurrencyModel`), and optional background delegation tools (`createDelegatedTaskTools`) to `@sortedyuan/coordination`.

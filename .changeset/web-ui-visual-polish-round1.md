---
"@sortedyuan/web-ui": minor
---

Refine the Web and Desktop workbench visual hierarchy and remove persistent debugging chrome:

- Collapse the reading filter toolbar, in-session history search bar, and per-run toggle headers by default; add a quiet topbar toggle button and `Ctrl/Cmd+F` shortcut to reveal them on demand while keeping urgent jump-to-approval, jump-to-latest, and pagination controls automatic.
- Replace the native browser checkbox in the "Errors only" filter with a styled monochrome pill toggle while preserving accessible checkbox semantics.
- Switch the topbar sidebar button to a `panel-left` icon without a stuck expanded background fill, and remove repetitive code icons from idle session rows.
- Refine user prompt blocks (borderless soft surface), composer elevation and alignment, dark/light contrast calibration, Windows variable-font stack, and low-saturation syntax highlighting tokens for code blocks.

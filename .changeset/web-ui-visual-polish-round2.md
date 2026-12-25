---
"@sortedyuan/web-ui": minor
---

Refine the details drawer, empty welcome surface, and modal utilities:

- Convert detail panel metadata into a compact two-column key-value grid with single-line monospace ellipsis + hover tooltips for paths and session identifiers, replace full-width stacked action buttons with a compact inline action row, and use an accessible `×` icon close button.
- Support double-clicking the topbar session title to open the rename dialog when `session.rename` is available.
- Add `.button.ghost` and `.sr-only` utility classes and refine session empty-state spacing and suggestion pills.

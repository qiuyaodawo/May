---
"@sortedyuan/web-ui": minor
---

Polish the Web workbench layout, dialogs, diff list, accessibility, and localization:

- Move the tool row inspect button into a reserved right slot inside the summary bar so hover actions never overlap status/duration/chevron and expanded tool cards align with the transcript column width.
- Replace raw `confirm()` on worktree deletion and fix session deletion dialogs using `createModalDialog` with right-aligned `.dialog-actions` and solid danger primary buttons.
- Restructure diff file rows into semantic status letter, directory-truncating path (keeping filenames visible), right-aligned tabular line counts, and concise restore labels.
- Streamline the topbar to two right-side actions by making the Git branch pill a `<button>` that opens worktrees and moving session export into the details drawer header.
  - **Breaking API change (`createWorkspaceUI`)**: `createWorkspaceUI().status` is now `HTMLButtonElement` instead of `HTMLSpanElement`. Update any code or types narrowing on `HTMLSpanElement` accordingly.
- Quiet the reading toolbar by hiding zero-value counters and hiding the empty history controls container.
- Add a subtle `Ctrl N` / `⌘N` hint to the sidebar New button, a rotating chevron to reasoning blocks, copy icon + 1.5s auto-reset feedback, and `aria-activedescendant` tracking in `createChoiceMenu`.
- Deduplicate `.workspace-patch` stylesheet rules, restyle native `<select>` inside MaybeClaw modals with a CSP-safe monochrome chevron, and localize additional workbench strings for `zh-CN` / `en` via an internal `ui-text` module.

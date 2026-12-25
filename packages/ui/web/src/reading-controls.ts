import { button, element, icon } from "./components.js";
import type { WebUiLocale } from "./types.js";
import { readingText } from "./ui-text.js";

export interface ReadingControls {
  readonly toggleButton: HTMLButtonElement;
  readonly toolbar: HTMLDivElement;
  readonly summary: HTMLSpanElement;
  readonly onlyErrors: HTMLInputElement;
  readonly jumpApproval: HTMLButtonElement;
  readonly latest: HTMLButtonElement;
  readonly toolControls: readonly HTMLElement[];
  readonly historyControls: HTMLDivElement;
  readonly searchForm: HTMLFormElement;
  readonly search: HTMLInputElement;
  readonly submit: HTMLButtonElement;
  readonly clear: HTMLButtonElement;
  readonly more: HTMLButtonElement;
  readonly info: HTMLSpanElement;
  readonly showEarlierChunk: HTMLButtonElement;
}

export function createReadingControls(callbacks: {
  readonly onToggleTools: () => void;
  readonly onJumpApproval: () => void;
  readonly onLatest: () => void;
  readonly onExpandAll: () => void;
  readonly onCollapseAll: () => void;
  readonly onClearSearch: () => void;
  readonly onLoadMore: () => void;
  readonly onShowEarlierChunk: () => void;
  readonly locale?: WebUiLocale;
}): ReadingControls {
  const copy = readingText(callbacks.locale);
  const isMac =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const toggleButton = button("", callbacks.onToggleTools, "icon-button reading-tools-toggle");
  toggleButton.append(icon("search"));
  toggleButton.setAttribute("aria-label", copy.toggleTools);
  toggleButton.setAttribute("aria-expanded", "false");
  toggleButton.title = `${copy.toggleTools} (${isMac ? "⌘F" : "Ctrl+F"})`;
  toggleButton.hidden = true;

  const toolbar = element("div", "reading-toolbar");
  toolbar.setAttribute("aria-label", copy.toolbarLabel);
  const summary = element("span", "reading-summary");
  summary.setAttribute("aria-live", "polite");
  const onlyErrors = element("input");
  onlyErrors.type = "checkbox";
  const errorLabel = element("label", "reading-filter");
  errorLabel.append(onlyErrors, document.createTextNode(copy.onlyErrors));

  const jumpApproval = button(copy.jumpApproval(0), callbacks.onJumpApproval);
  const latest = button(copy.latest, callbacks.onLatest);
  latest.hidden = true;
  const toolControls = [
    summary,
    button(copy.expandAll, callbacks.onExpandAll),
    button(copy.collapseAll, callbacks.onCollapseAll),
    errorLabel,
  ];
  toolbar.append(...toolControls, jumpApproval, latest);

  const historyControls = element("div", "history-controls");
  const searchForm = element("form", "history-search");
  const search = element("input");
  search.type = "search";
  search.maxLength = 256;
  search.placeholder = copy.searchPlaceholder;
  search.setAttribute("aria-label", copy.searchAriaLabel);
  const submit = element("button", "button", copy.searchSubmit);
  submit.type = "submit";
  const clear = button(copy.searchClear, callbacks.onClearSearch);
  searchForm.append(search, submit, clear);

  const more = button(copy.loadMore, callbacks.onLoadMore);
  const info = element("span", "history-info");
  info.setAttribute("role", "status");
  const showEarlierChunk = button("", callbacks.onShowEarlierChunk);
  showEarlierChunk.className = "button transcript-window-more";
  showEarlierChunk.hidden = true;
  historyControls.append(searchForm, more, info, showEarlierChunk);

  return {
    toggleButton,
    toolbar,
    summary,
    onlyErrors,
    jumpApproval,
    latest,
    toolControls,
    historyControls,
    searchForm,
    search,
    submit,
    clear,
    more,
    info,
    showEarlierChunk,
  };
}

export function syncReadingControls(
  controls: ReadingControls,
  state: {
    readonly hasHistory: boolean;
    readonly hasSelected: boolean;
    readonly connected: boolean;
    readonly selecting: boolean;
    readonly loading: boolean;
    readonly cursor: string | null;
    readonly query: string;
    readonly following: boolean;
    readonly unread: boolean;
    readonly blockCount: number;
    readonly interactionCount: number;
    readonly visibleCount: number;
    readonly hasTools: boolean;
    readonly toolsOpen: boolean;
  },
  copy: ReturnType<typeof readingText>,
): void {
  const {
    toggleButton,
    toolbar,
    onlyErrors,
    jumpApproval,
    latest,
    toolControls,
    historyControls,
    searchForm,
    submit,
    clear,
    more,
    info,
  } = controls;
  more.hidden = !state.hasHistory || !state.cursor;
  more.disabled = state.loading || !state.connected || state.selecting;
  more.textContent = state.query ? copy.loadMoreMatches : copy.loadMore;
  submit.disabled = state.loading || !state.hasSelected || !state.connected || state.selecting;
  const hasHistorySearch = state.hasHistory && (state.visibleCount > 0 || Boolean(state.query));
  toggleButton.hidden = !state.hasTools && !hasHistorySearch;
  toggleButton.setAttribute("aria-expanded", String(state.toolsOpen));
  toggleButton.classList.toggle("is-active", state.toolsOpen || onlyErrors.checked || Boolean(state.query));
  searchForm.hidden = !hasHistorySearch || (!state.toolsOpen && !state.query);
  clear.hidden = !state.query;
  latest.hidden = state.following || state.blockCount === 0;
  latest.textContent = state.unread ? copy.latestUnread : copy.latest;
  jumpApproval.hidden = state.interactionCount === 0;
  jumpApproval.textContent = copy.jumpApproval(state.interactionCount);
  const showToolControls = (state.toolsOpen || onlyErrors.checked) && (state.hasTools || onlyErrors.checked);
  for (const control of toolControls) control.hidden = !showToolControls;
  toolbar.hidden = [...toolbar.children].every((child) => (child as HTMLElement).hidden);
  info.hidden = !info.textContent;
  historyControls.hidden = [...historyControls.children].every((child) => (child as HTMLElement).hidden);
}

export function bindReadingShortcuts(options: {
  readonly toolbar: HTMLElement;
  readonly historyControls: HTMLElement;
  readonly toggleButton: HTMLButtonElement;
  readonly isOpen: () => boolean;
  readonly hasContent: () => boolean;
  readonly hasActiveFilter: () => boolean;
  readonly setOpen: (open: boolean, focusSearch?: boolean) => void;
  readonly signal: AbortSignal;
}): void {
  document.addEventListener(
    "keydown",
    (event) => {
      if (document.querySelector("dialog[open]")) return;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "f") {
        if (options.hasContent() || options.hasActiveFilter()) {
          event.preventDefault();
          options.setOpen(true, true);
        }
        return;
      }
      if (event.key === "Escape" && options.isOpen() && !options.hasActiveFilter()) {
        const active = document.activeElement;
        if (options.toolbar.contains(active) || options.historyControls.contains(active)) {
          event.preventDefault();
          options.setOpen(false);
          options.toggleButton.focus();
        }
      }
    },
    { signal: options.signal },
  );
}

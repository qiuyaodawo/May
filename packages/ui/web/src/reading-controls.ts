import { button, element } from "./components.js";
import type { WebUiLocale } from "./types.js";
import { readingText } from "./ui-text.js";

export interface ReadingControls {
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

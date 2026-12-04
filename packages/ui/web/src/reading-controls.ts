import { button, element } from "./components.js";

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
}): ReadingControls {
  const toolbar = element("div", "reading-toolbar");
  toolbar.setAttribute("aria-label", "执行过程阅读");
  const summary = element("span", "reading-summary");
  summary.setAttribute("aria-live", "polite");
  const onlyErrors = element("input");
  onlyErrors.type = "checkbox";
  const errorLabel = element("label", "reading-filter");
  errorLabel.append(onlyErrors, document.createTextNode("只看异常"));

  const jumpApproval = button("定位待审批", callbacks.onJumpApproval);
  const latest = button("回到最新", callbacks.onLatest);
  latest.hidden = true;
  const toolControls = [
    summary,
    button("展开全部", callbacks.onExpandAll),
    button("收起全部", callbacks.onCollapseAll),
    errorLabel,
  ];
  toolbar.append(...toolControls, jumpApproval, latest);

  const historyControls = element("div", "history-controls");
  const searchForm = element("form", "history-search");
  const search = element("input");
  search.type = "search";
  search.maxLength = 256;
  search.placeholder = "搜索当前会话或任务的内容";
  search.setAttribute("aria-label", "搜索历史内容");
  const submit = element("button", "button", "搜索内容");
  submit.type = "submit";
  const clear = button("清除搜索", callbacks.onClearSearch);
  searchForm.append(search, submit, clear);

  const more = button("加载更早记录", callbacks.onLoadMore);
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

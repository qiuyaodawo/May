import { parsePatch } from "diff";
import type { UiFileDiff, UiWorkspaceDiff } from "@sortedyuan/ui-client";
import { button, element } from "./dom.js";

export interface DiffViewCallbacks {
  readonly ready: (command: string) => boolean;
  readonly hasCommand: (command: string) => boolean;
  readonly onViewScope: (scope: "session" | "workspace") => void;
  readonly onPreviewRestore: (runId: string, path: string) => void;
  readonly onApplyRestore: (previewId: string) => void;
}

export interface DiffViewState {
  selectedFile: number;
  searchText: string;
  patchScroll: HTMLElement | undefined;
}

const FILE_STATUS_LABELS: Readonly<Record<UiFileDiff["status"], string>> = {
  added: "新增",
  modified: "修改",
  deleted: "删除",
  renamed: "重命名",
  copied: "复制",
  untracked: "未跟踪",
};

interface ParsedPatchRow {
  readonly kind: "hunk" | "added" | "removed" | "context";
  readonly oldLine: string;
  readonly newLine: string;
  readonly text: string;
}

function parsePatchRows(patch: string): ParsedPatchRow[] {
  const rows: ParsedPatchRow[] = [];
  const parsed = parsePatch(patch);
  const hasHunks = parsed.some((entry) => entry.hunks.length > 0);
  if (!hasHunks) {
    const trimmed = patch.replace(/\r?\n$/u, "");
    if (!trimmed) return rows;
    for (const line of trimmed.split(/\r?\n/u)) {
      rows.push({ kind: "context", oldLine: "", newLine: "", text: line });
    }
    return rows;
  }

  for (const entry of parsed) {
    if (entry.oldFileName) {
      rows.push({ kind: "context", oldLine: "", newLine: "", text: `--- ${entry.oldFileName}` });
    }
    if (entry.newFileName) {
      rows.push({ kind: "context", oldLine: "", newLine: "", text: `+++ ${entry.newFileName}` });
    }
    for (const hunk of entry.hunks) {
      rows.push({
        kind: "hunk",
        oldLine: "",
        newLine: "",
        text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      });
      let oldNum = hunk.oldStart;
      let newNum = hunk.newStart;
      for (const line of hunk.lines) {
        if (line.startsWith("+")) {
          rows.push({ kind: "added", oldLine: "", newLine: String(newNum++), text: line });
        } else if (line.startsWith("-")) {
          rows.push({ kind: "removed", oldLine: String(oldNum++), newLine: "", text: line });
        } else if (line.startsWith("\\")) {
          rows.push({ kind: "context", oldLine: "", newLine: "", text: line });
        } else {
          rows.push({ kind: "context", oldLine: String(oldNum++), newLine: String(newNum++), text: line });
        }
      }
    }
  }
  return rows;
}

export function renderDiffView(
  content: HTMLElement,
  diff: UiWorkspaceDiff,
  viewState: DiffViewState,
  callbacks: DiffViewCallbacks,
  rerender: () => void,
): void {
  viewState.patchScroll = undefined;
  content.replaceChildren();

  const header = element("div", "diff-view-header");
  const titleBlock = element("div", "diff-view-title-block");
  titleBlock.append(element("h2", "", diff.title));
  const target = diff.uncommitted ? "当前未提交变化" : diff.to?.slice(0, 12);
  if (diff.from && target)
    titleBlock.append(element("p", "checkpoint-version", `${diff.from.slice(0, 12)} → ${target}`));

  const scopes = element("div", "diff-scopes");
  for (const [scope, label] of [
    ["session", "整个 Session"],
    ["workspace", "当前工作区"],
  ] as const) {
    const action = button(label, () => callbacks.onViewScope(scope), `button${diff.scope === scope ? " active" : ""}`);
    action.disabled = !callbacks.ready("changes.view");
    scopes.append(action);
  }
  header.append(titleBlock, scopes);
  content.append(header);

  if (diff.restorePreviewId) {
    const previewId = diff.restorePreviewId;
    const banner = element("div", "diff-restore-banner");
    const apply = button("确认恢复文件", () => callbacks.onApplyRestore(previewId), "button primary");
    apply.disabled = !callbacks.ready("changes.restore.apply");
    banner.append(
      element("p", "detail-note", "确认后将使用预览的历史文件内容。宿主会再次检查当前文件是否发生变化。"),
      apply,
    );
    content.append(banner);
  }

  const total = diff.files.reduce(
    (result, file) => ({
      additions: result.additions + file.additions,
      deletions: result.deletions + file.deletions,
    }),
    { additions: 0, deletions: 0 },
  );
  content.append(element("p", "diff-summary", `${diff.files.length} 个文件 · +${total.additions} -${total.deletions}`));

  if (!diff.files.length) {
    content.append(element("p", "diff-empty", "没有文件变化。"));
    return;
  }

  const layout = element("div", "diff-layout");
  const list = element("div", "diff-files");
  list.setAttribute("role", "list");

  for (const [index, file] of diff.files.entries()) {
    const row = element("div", "diff-file-row");
    const statText = file.binary ? "二进制文件" : `+${file.additions} -${file.deletions}`;
    const item = button(
      `${file.path} · ${file.status} · ${statText}`,
      () => {
        viewState.selectedFile = index;
        rerender();
      },
      "diff-file-item",
    );
    item.setAttribute("aria-pressed", String(index === viewState.selectedFile));
    item.title = `${file.path}（${FILE_STATUS_LABELS[file.status]}）`;
    row.append(item);

    if (diff.runId && !diff.restorePreviewId && callbacks.hasCommand("changes.restore.preview")) {
      const runId = diff.runId;
      const restore = button(
        `预览恢复 ${file.path}`,
        () => callbacks.onPreviewRestore(runId, file.path),
        "text-button diff-restore-trigger",
      );
      restore.disabled = !callbacks.ready("changes.restore.preview");
      row.append(restore);
    }
    list.append(row);
  }

  const pane = element("div", "diff-pane");
  const file = diff.files[viewState.selectedFile] ?? diff.files[0];
  if (!file) return;

  if (file.binary) {
    pane.append(element("p", "diff-empty", "二进制文件无法显示文本 diff。"));
    layout.append(list, pane);
    content.append(layout);
    return;
  }

  const findLine = (next: boolean) => {
    const scroll = viewState.patchScroll;
    if (!scroll) return;
    const lines = [...scroll.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
    const current = lines.findIndex((line) => line.classList.contains("diff-match"));
    for (const line of lines) line.classList.remove("diff-match");
    if (!viewState.searchText) return;
    const needle = viewState.searchText.toLocaleLowerCase();
    const matching = lines
      .map((line, index) => ({ line, index }))
      .filter((item) => item.line.textContent?.toLocaleLowerCase().includes(needle));
    const target = (next ? matching.find((item) => item.index > current) : undefined) ?? matching[0];
    target?.line.classList.add("diff-match");
    target?.line.scrollIntoView({ block: "nearest" });
  };

  const nextChange = () => {
    const scroll = viewState.patchScroll;
    if (!scroll) return;
    const lines = [...scroll.querySelectorAll<HTMLElement>(".diff-hunk")];
    if (!lines.length) return;
    const current = lines.findIndex((line) => line.classList.contains("diff-current-hunk"));
    for (const line of lines) line.classList.remove("diff-current-hunk");
    const target = lines[(current + 1) % lines.length];
    target?.classList.add("diff-current-hunk");
    target?.scrollIntoView({ block: "nearest" });
  };

  const navigation = element("div", "diff-navigation");
  const fileCaption = element("span", "diff-pane-path", file.path);
  const search = element("input", "diff-search-input");
  search.type = "search";
  search.placeholder = "搜索 diff 内容";
  search.value = viewState.searchText;
  search.setAttribute("aria-label", "搜索 diff 内容");
  search.oninput = () => {
    viewState.searchText = search.value;
    findLine(false);
  };
  navigation.append(
    fileCaption,
    search,
    button("下一处匹配", () => findLine(true)),
    button("下一处修改", () => nextChange()),
  );
  pane.append(navigation);

  const patchScroll = element("pre", "workspace-patch");
  patchScroll.tabIndex = 0;
  patchScroll.setAttribute("aria-label", `${file.path} unified diff`);
  for (const row of parsePatchRows(file.patch)) {
    const rowEl = element(
      "span",
      row.kind === "added"
        ? "diff-row diff-added"
        : row.kind === "removed"
          ? "diff-row diff-removed"
          : row.kind === "hunk"
            ? "diff-row diff-hunk"
            : "diff-row diff-context",
    );
    const oldGutter = element("span", "diff-gutter", row.oldLine);
    oldGutter.setAttribute("aria-hidden", "true");
    const newGutter = element("span", "diff-gutter", row.newLine);
    newGutter.setAttribute("aria-hidden", "true");
    const codeEl = element("span", "diff-code", row.text);
    rowEl.append(oldGutter, newGutter, codeEl);
    patchScroll.append(rowEl);
  }
  viewState.patchScroll = patchScroll;
  pane.append(patchScroll);
  layout.append(list, pane);
  content.append(layout);

  if (viewState.searchText) findLine(false);
}

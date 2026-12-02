import { parsePatch } from "diff";
import type { UiFileDiff, UiWorkspaceDiff } from "@sortedyuan/ui-client";
import { createQuoteCommentEditor, type DiffLineComment } from "./diff-comments.js";
import { button, element } from "./dom.js";
import { appendHighlightedCode, detectLanguageFromPath } from "./syntax-highlight.js";

export interface DiffViewCallbacks {
  readonly ready: (command: string) => boolean;
  readonly hasCommand: (command: string) => boolean;
  readonly onViewScope: (scope: "session" | "workspace") => void;
  readonly onPreviewRestore: (runId: string, path: string) => void;
  readonly onApplyRestore: (previewId: string) => void;
  readonly onAddReviewComment?: (comment: Omit<DiffLineComment, "id">) => void;
  readonly onSendReviewComment?: (comment: Omit<DiffLineComment, "id">) => void;
}

export interface DiffCommentTarget {
  readonly filePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly side: "old" | "new";
  readonly excerpt: string;
}

export interface DiffViewState {
  selectedFile: number;
  searchText: string;
  layoutMode: "unified" | "split";
  patchScroll: HTMLElement | undefined;
  activeCommentTarget?: DiffCommentTarget | undefined;
  highlightedLine?: { readonly filePath: string; readonly line: number; readonly side: "old" | "new" } | undefined;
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

interface SplitRow {
  readonly hunk?: string;
  readonly left?: ParsedPatchRow;
  readonly right?: ParsedPatchRow;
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

function pairSplitRows(rows: readonly ParsedPatchRow[]): SplitRow[] {
  const result: SplitRow[] = [];
  let i = 0;
  while (i < rows.length) {
    const row = rows[i];
    if (!row) break;
    if (row.kind === "hunk") {
      result.push({ hunk: row.text });
      i += 1;
      continue;
    }
    if (row.kind === "context") {
      result.push({ left: row, right: row });
      i += 1;
      continue;
    }
    const removed: ParsedPatchRow[] = [];
    const added: ParsedPatchRow[] = [];
    while (i < rows.length && rows[i]?.kind === "removed") {
      const item = rows[i++];
      if (item) removed.push(item);
    }
    while (i < rows.length && rows[i]?.kind === "added") {
      const item = rows[i++];
      if (item) added.push(item);
    }
    const count = Math.max(removed.length, added.length);
    for (let k = 0; k < count; k++) {
      const left = removed[k];
      const right = added[k];
      result.push({
        ...(left ? { left } : {}),
        ...(right ? { right } : {}),
      });
    }
  }
  return result;
}

function appendCodeCell(target: HTMLElement, row: ParsedPatchRow, language: string): void {
  if (row.kind === "hunk" || !row.text) {
    target.textContent = row.text;
    return;
  }
  const lead = row.text[0];
  if (lead === "+" || lead === "-" || lead === " ") {
    target.append(document.createTextNode(lead));
    appendHighlightedCode(target, row.text.slice(1), language);
  } else {
    appendHighlightedCode(target, row.text, language);
  }
}

function resolveRowLine(row: ParsedPatchRow): { readonly side: "old" | "new"; readonly line: number } | null {
  if (row.kind === "removed" && row.oldLine) return { side: "old", line: Number(row.oldLine) };
  if (row.newLine) return { side: "new", line: Number(row.newLine) };
  if (row.oldLine) return { side: "old", line: Number(row.oldLine) };
  return null;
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
        viewState.activeCommentTarget = undefined;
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
    const lines = [...scroll.querySelectorAll<HTMLElement>(".diff-row, .diff-split-row")];
    const current = lines.findIndex((line) => line.classList.contains("diff-match"));
    for (const line of lines) line.classList.remove("diff-match");
    if (!viewState.searchText) return;
    const needle = viewState.searchText.toLocaleLowerCase();
    const matching = lines
      .map((line, index) => ({ line, index }))
      .filter((item) => item.line.textContent?.toLocaleLowerCase().includes(needle));
    const targetRow = (next ? matching.find((item) => item.index > current) : undefined) ?? matching[0];
    targetRow?.line.classList.add("diff-match");
    targetRow?.line.scrollIntoView({ block: "nearest" });
  };

  const nextChange = () => {
    const scroll = viewState.patchScroll;
    if (!scroll) return;
    const lines = [...scroll.querySelectorAll<HTMLElement>(".diff-hunk")];
    if (!lines.length) return;
    const current = lines.findIndex((line) => line.classList.contains("diff-current-hunk"));
    for (const line of lines) line.classList.remove("diff-current-hunk");
    const targetHunk = lines[(current + 1) % lines.length];
    targetHunk?.classList.add("diff-current-hunk");
    targetHunk?.scrollIntoView({ block: "nearest" });
  };

  const navigation = element("div", "diff-navigation");
  const fileCaption = element("span", "diff-pane-path", file.path);
  const modeToggle = element("div", "diff-mode-toggle");
  modeToggle.setAttribute("role", "group");
  modeToggle.setAttribute("aria-label", "Diff 视图模式");
  for (const [mode, label] of [
    ["unified", "统一视图"],
    ["split", "并排对比"],
  ] as const) {
    const btnEl = button(
      label,
      () => {
        if (viewState.layoutMode === mode) return;
        viewState.layoutMode = mode;
        rerender();
      },
      `button diff-mode-btn${viewState.layoutMode === mode ? " active" : ""}`,
    );
    btnEl.setAttribute("aria-pressed", String(viewState.layoutMode === mode));
    modeToggle.append(btnEl);
  }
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
    modeToggle,
    search,
    button("下一处匹配", () => findLine(true)),
    button("下一处修改", () => nextChange()),
  );
  pane.append(navigation);

  const parsedRows = parsePatchRows(file.patch);
  const language = detectLanguageFromPath(file.path);
  const canComment = Boolean(callbacks.onAddReviewComment || callbacks.onSendReviewComment);
  const canSendNow = Boolean(callbacks.onSendReviewComment && callbacks.ready("message.submit"));

  const openCommentForLine = (side: "old" | "new", lineNum: number, lineText: string, shiftKey: boolean) => {
    const prev = viewState.activeCommentTarget;
    if (shiftKey && prev && prev.filePath === file.path && prev.side === side) {
      const startLine = Math.min(prev.startLine, lineNum);
      const endLine = Math.max(prev.endLine, lineNum);
      const excerpt = parsedRows
        .filter((row) => {
          const num = Number(side === "old" ? row.oldLine : row.newLine);
          return Number.isFinite(num) && num >= startLine && num <= endLine;
        })
        .map((row) => row.text)
        .join("\n");
      viewState.activeCommentTarget = {
        filePath: file.path,
        startLine,
        endLine,
        side,
        excerpt: excerpt || lineText,
      };
    } else {
      viewState.activeCommentTarget = {
        filePath: file.path,
        startLine: lineNum,
        endLine: lineNum,
        side,
        excerpt: lineText,
      };
    }
    rerender();
  };

  const maybeMountCommentEditor = (container: HTMLElement, side: "old" | "new", lineNum: number) => {
    const active = viewState.activeCommentTarget;
    if (!active || active.filePath !== file.path || active.side !== side || active.endLine !== lineNum) return;
    container.append(
      createQuoteCommentEditor({
        ...active,
        canSendNow,
        onAddToPrompt: (comment) => {
          viewState.activeCommentTarget = undefined;
          callbacks.onAddReviewComment?.(comment);
          rerender();
        },
        onSendNow: (comment) => {
          viewState.activeCommentTarget = undefined;
          callbacks.onSendReviewComment?.(comment);
          rerender();
        },
        onCancel: () => {
          viewState.activeCommentTarget = undefined;
          rerender();
        },
      }),
    );
  };

  const makeAddCommentButton = (side: "old" | "new", lineNum: number, lineText: string): HTMLButtonElement => {
    const trigger = element("button", "diff-comment-trigger", "+");
    trigger.type = "button";
    trigger.title = "添加行评论（按住 Shift 点击可选择多行）";
    trigger.setAttribute("aria-label", `在第 ${lineNum} 行添加评论`);
    trigger.addEventListener("click", (event) => {
      event.stopPropagation();
      openCommentForLine(side, lineNum, lineText, event.shiftKey);
    });
    return trigger;
  };

  const patchScroll = element("div", `workspace-patch${viewState.layoutMode === "split" ? " is-split" : ""}`);
  patchScroll.tabIndex = 0;
  patchScroll.setAttribute(
    "aria-label",
    `${file.path} ${viewState.layoutMode === "split" ? "side-by-side" : "unified"} diff`,
  );

  let jumpTargetEl: HTMLElement | undefined;

  if (viewState.layoutMode === "unified") {
    for (const row of parsedRows) {
      const info = resolveRowLine(row);
      const highlighted =
        viewState.highlightedLine?.filePath === file.path &&
        ((info !== null &&
          viewState.highlightedLine.side === info.side &&
          viewState.highlightedLine.line === info.line) ||
          (row.kind === "context" &&
            viewState.highlightedLine.side === "old" &&
            row.oldLine !== "" &&
            Number(row.oldLine) === viewState.highlightedLine.line));
      const rowEl = element(
        "div",
        `${
          row.kind === "added"
            ? "diff-row diff-added"
            : row.kind === "removed"
              ? "diff-row diff-removed"
              : row.kind === "hunk"
                ? "diff-row diff-hunk"
                : "diff-row diff-context"
        }${highlighted ? " diff-jump-highlight" : ""}`,
      );
      if (highlighted) jumpTargetEl = rowEl;

      const actionCell = element("span", "diff-comment-gutter");
      if (canComment && info !== null) {
        actionCell.append(makeAddCommentButton(info.side, info.line, row.text));
      }
      const oldGutter = element("span", "diff-gutter", row.oldLine);
      oldGutter.setAttribute("aria-hidden", "true");
      const newGutter = element("span", "diff-gutter", row.newLine);
      newGutter.setAttribute("aria-hidden", "true");
      const codeEl = element("span", "diff-code");
      appendCodeCell(codeEl, row, language);
      rowEl.append(actionCell, oldGutter, newGutter, codeEl);
      patchScroll.append(rowEl);
      if (info !== null) maybeMountCommentEditor(patchScroll, info.side, info.line);
    }
  } else {
    for (const pair of pairSplitRows(parsedRows)) {
      if (pair.hunk !== undefined) {
        const hunkEl = element("div", "diff-row diff-hunk diff-split-hunk", pair.hunk);
        patchScroll.append(hunkEl);
        continue;
      }
      const splitRow = element("div", "diff-split-row");
      const buildCell = (side: "old" | "new", row: ParsedPatchRow | undefined): HTMLElement => {
        const lineStr = side === "old" ? (row?.oldLine ?? "") : (row?.newLine ?? "");
        const lineNum = lineStr ? Number(lineStr) : null;
        const highlighted =
          lineNum !== null &&
          viewState.highlightedLine?.filePath === file.path &&
          viewState.highlightedLine.side === side &&
          viewState.highlightedLine.line === lineNum;
        const tone = !row
          ? "diff-split-empty"
          : row.kind === "added"
            ? "diff-added"
            : row.kind === "removed"
              ? "diff-removed"
              : "diff-context";
        const cell = element("div", `diff-split-cell ${tone}${highlighted ? " diff-jump-highlight" : ""}`);
        if (highlighted) jumpTargetEl = cell;
        const actionCell = element("span", "diff-comment-gutter");
        if (canComment && row && lineNum !== null) {
          actionCell.append(makeAddCommentButton(side, lineNum, row.text));
        }
        const ln = element("span", "diff-gutter", lineStr);
        ln.setAttribute("aria-hidden", "true");
        const codeEl = element("span", "diff-code");
        if (row) appendCodeCell(codeEl, row, language);
        cell.append(actionCell, ln, codeEl);
        return cell;
      };
      splitRow.append(buildCell("old", pair.left), buildCell("new", pair.right));
      patchScroll.append(splitRow);
      if (pair.left?.oldLine) maybeMountCommentEditor(patchScroll, "old", Number(pair.left.oldLine));
      if (pair.right?.newLine) maybeMountCommentEditor(patchScroll, "new", Number(pair.right.newLine));
    }
  }

  viewState.patchScroll = patchScroll;
  pane.append(patchScroll);
  layout.append(list, pane);
  content.append(layout);

  if (jumpTargetEl) {
    jumpTargetEl.scrollIntoView({ block: "center" });
  } else if (viewState.searchText) {
    findLine(false);
  }
}

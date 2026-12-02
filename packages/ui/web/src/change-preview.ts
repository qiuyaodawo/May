import { parsePatch } from "diff";
import type { UiBlock } from "@sortedyuan/ui-client";
import type { WebUiRenderer } from "./dom.js";
import { appendHighlightedCode, detectLanguageFromPath } from "./syntax-highlight.js";

/**
 * Shared browser-safe renderer for structured unified diff previews (`maybecode.change-preview` v1).
 * @experimental
 */
export const changePreviewRenderer: WebUiRenderer<UiBlock> = (block) => {
  const root = document.createElement("div");
  root.className = "change-preview";
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "代码变更预览");
  const fallback = () => {
    const pre = document.createElement("pre");
    pre.className = "tool-content";
    pre.textContent = block.presentation?.text ?? "";
    root.append(pre);
    return root;
  };
  if (block.presentation?.version !== 1) return fallback();
  let value: unknown;
  try {
    value = JSON.parse(block.presentation.text);
  } catch {
    return fallback();
  }
  if (!value || typeof value !== "object") return fallback();
  const previewDto = value as Record<string, unknown>;
  if (previewDto.status === "unavailable") {
    const reason = typeof previewDto.reason === "string" ? previewDto.reason : "无法生成代码变更预览。";
    const pre = document.createElement("pre");
    pre.className = "tool-content";
    pre.textContent = reason;
    root.append(pre);
    return root;
  }
  if (typeof previewDto.diff !== "string") return fallback();
  const diffText = previewDto.diff;

  const patches = parsePatch(diffText);
  const hasHunks = patches.some((entry) => entry.hunks.length > 0);
  if (!hasHunks) return fallback();

  let addCount = typeof previewDto.additions === "number" ? previewDto.additions : undefined;
  let removeCount = typeof previewDto.deletions === "number" ? previewDto.deletions : undefined;
  if (addCount === undefined || removeCount === undefined) {
    let computedAdd = 0,
      computedRemove = 0;
    for (const patch of patches) {
      for (const hunk of patch.hunks) {
        for (const line of hunk.lines) {
          if (line.startsWith("+")) computedAdd++;
          else if (line.startsWith("-")) computedRemove++;
        }
      }
    }
    if (addCount === undefined) addCount = computedAdd;
    if (removeCount === undefined) removeCount = computedRemove;
  }

  const filePath =
    typeof previewDto.path === "string"
      ? previewDto.path
      : patches[0]?.newFileName || patches[0]?.oldFileName || "文件";
  const fileLanguage = detectLanguageFromPath(filePath);

  const title = document.createElement("div");
  title.className = "diff-caption";
  const titleText = document.createElement("span");
  titleText.textContent = `变更预览 · ${filePath}`;
  titleText.style.overflowWrap = "anywhere";
  title.append(titleText);
  const stats = document.createElement("span");
  stats.className = "diff-stats";
  stats.setAttribute("aria-label", `代码变更统计：增加 ${addCount} 行，删除 ${removeCount} 行`);
  const addBadge = document.createElement("span");
  addBadge.className = "diff-stat diff-stat-add";
  addBadge.textContent = `+${addCount}`;
  const removeBadge = document.createElement("span");
  removeBadge.className = "diff-stat diff-stat-remove";
  removeBadge.textContent = `-${removeCount}`;
  stats.append(addBadge, document.createTextNode(" "), removeBadge);
  title.append(stats);
  root.append(title);

  const pre = document.createElement("pre");
  pre.className = "diff-content";
  pre.setAttribute("tabindex", "0");
  pre.setAttribute("aria-label", `${filePath} 的差异对比内容`);

  for (const patch of patches) {
    if (patch.oldFileName) {
      const oldHeader = document.createElement("span");
      oldHeader.className = "diff-header";
      oldHeader.textContent = `--- ${patch.oldFileName}\n`;
      pre.append(oldHeader);
    }
    if (patch.newFileName) {
      const newHeader = document.createElement("span");
      newHeader.className = "diff-header";
      newHeader.textContent = `+++ ${patch.newFileName}\n`;
      pre.append(newHeader);
    }
    for (const hunk of patch.hunks) {
      const location = document.createElement("span");
      location.className = "diff-location";
      location.textContent = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\n`;
      pre.append(location);

      let oldLine = hunk.oldStart;
      let newLine = hunk.newStart;
      for (const line of hunk.lines) {
        const span = document.createElement("span");
        const operation = line[0];
        let oldNum = "";
        let newNum = "";
        if (operation === "+") {
          span.className = "diff-add";
          span.setAttribute("data-diff-type", "addition");
          newNum = String(newLine++);
        } else if (operation === "-") {
          span.className = "diff-remove";
          span.setAttribute("data-diff-type", "deletion");
          oldNum = String(oldLine++);
        } else if (operation === "\\") {
          span.className = "diff-notice";
        } else {
          span.className = "diff-context";
          oldNum = String(oldLine++);
          newNum = String(newLine++);
        }
        const oldCol = document.createElement("span");
        oldCol.className = "diff-ln";
        oldCol.setAttribute("aria-hidden", "true");
        oldCol.textContent = oldNum;
        const newCol = document.createElement("span");
        newCol.className = "diff-ln";
        newCol.setAttribute("aria-hidden", "true");
        newCol.textContent = newNum;
        const code = document.createElement("span");
        if (operation === "+" || operation === "-" || operation === " ") {
          code.append(document.createTextNode(operation));
          appendHighlightedCode(code, line.slice(1) + "\n", fileLanguage);
        } else {
          code.textContent = line + "\n";
        }
        span.append(oldCol, newCol, code);
        pre.append(span);
      }
    }
  }
  root.append(pre);
  return root;
};

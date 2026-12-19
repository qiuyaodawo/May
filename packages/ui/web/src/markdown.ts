import { healStreamingMarkdown } from "./markdown-heal.js";
import { appendLazyHighlightedCode } from "./syntax-highlight.js";

/** @experimental */
export interface MarkdownOptions {
  readonly streaming?: boolean;
}

type TableAlignment = "left" | "center" | "right" | null;

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?(?:\s*\|\s*:?-{3,}:?)*\s*\|?\s*$/u.test(line);
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\||\|$/gu, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function parseAlignments(line: string): TableAlignment[] {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return null;
  });
}

function renderCodeBlock(language: string, code: string): HTMLElement {
  const figure = document.createElement("figure");
  figure.className = "code-block";
  const caption = document.createElement("figcaption");
  const langBadge = document.createElement("span");
  langBadge.className = "code-lang-badge";
  langBadge.textContent = language || "代码";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "code-copy-button";
  copy.textContent = "复制";
  let copyResetTimer: ReturnType<typeof setTimeout> | undefined;
  copy.onclick = () => {
    const resetLater = () => {
      clearTimeout(copyResetTimer);
      copyResetTimer = setTimeout(() => {
        if (copy.isConnected) copy.textContent = "复制";
      }, 1_500);
    };
    if (!navigator.clipboard?.writeText) {
      copy.textContent = "复制失败";
      resetLater();
      return;
    }
    navigator.clipboard.writeText(code).then(
      () => {
        copy.textContent = "已复制";
        resetLater();
      },
      () => {
        copy.textContent = "复制失败";
        resetLater();
      },
    );
  };
  caption.append(langBadge, copy);
  const pre = document.createElement("pre");
  const el = document.createElement("code");
  if (language) el.dataset.language = language;
  appendLazyHighlightedCode(el, code, language);
  pre.append(el);
  figure.append(caption, pre);
  return figure;
}

interface ListFrame {
  readonly indent: number;
  readonly tag: "ul" | "ol";
  readonly list: HTMLElement;
}

/**
 * Safe GFM Markdown renderer built exclusively with DOM APIs (zero `innerHTML`).
 * Supports streaming tail-healing, syntax-highlighted fences, nested lists, task lists,
 * aligned tables, blockquotes, strikethrough, bold, italics, and safe HTTP(S) links.
 * @experimental
 */
export function markdown(source: string, options: MarkdownOptions = {}): HTMLElement {
  const root = document.createElement("div");
  root.className = "markdown";
  const prepared = options.streaming ? healStreamingMarkdown(source) : source;
  const lines = prepared.replace(/\r\n/gu, "\n").split("\n");
  const listStack: ListFrame[] = [];

  const closeLists = () => {
    listStack.length = 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmedStart = line.trimStart();

    // Fenced code blocks (``` or ~~~)
    const fenceOpen = /^(`{3,}|~{3,})(.*)$/u.exec(trimmedStart);
    if (fenceOpen && fenceOpen[1]) {
      closeLists();
      const marker = fenceOpen[1];
      const char = marker[0] ?? "`";
      const closeRe = new RegExp(`^${char}{${marker.length},}\\s*$`, "u");
      const language = (fenceOpen[2] ?? "").trim().split(/\s+/u)[0]?.slice(0, 40) ?? "";
      const codeLines: string[] = [];
      while (i + 1 < lines.length) {
        const nextLine = lines[++i] ?? "";
        if (closeRe.test(nextLine.trimStart())) break;
        codeLines.push(nextLine);
      }
      root.append(renderCodeBlock(language, codeLines.join("\n")));
      continue;
    }

    if (!line.trim()) {
      closeLists();
      continue;
    }

    // GFM tables with optional alignment
    const nextLine = lines[i + 1] ?? "";
    if (line.includes("|") && isTableSeparator(nextLine)) {
      closeLists();
      const alignments = parseAlignments(nextLine);
      const wrapper = document.createElement("div");
      wrapper.className = "table-scroll";
      const table = document.createElement("table");
      const thead = document.createElement("thead");
      const tbody = document.createElement("tbody");

      const buildRow = (text: string, header: boolean) => {
        const tr = document.createElement("tr");
        const cells = splitTableRow(text);
        cells.forEach((cell, colIndex) => {
          const td = document.createElement(header ? "th" : "td");
          const align = alignments[colIndex] ?? null;
          if (align) td.style.textAlign = align;
          renderInline(td, cell);
          tr.append(td);
        });
        return tr;
      };

      thead.append(buildRow(line, true));
      i += 1; // skip separator
      while (i + 1 < lines.length) {
        const rowLine = lines[i + 1] ?? "";
        if (!rowLine.trim() || !rowLine.includes("|")) break;
        i += 1;
        tbody.append(buildRow(rowLine, false));
      }
      table.append(thead);
      if (tbody.childElementCount > 0) table.append(tbody);
      wrapper.append(table);
      root.append(wrapper);
      continue;
    }

    // Headings
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/u.exec(line);
    if (heading && heading[1] && heading[2]) {
      closeLists();
      const level = Math.min(heading[1].length + 1, 6);
      const h = document.createElement(`h${level}`);
      renderInline(h, heading[2]);
      root.append(h);
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/u.test(line)) {
      closeLists();
      root.append(document.createElement("hr"));
      continue;
    }

    // Multi-line blockquotes
    if (/^\s*>\s?/u.test(line)) {
      closeLists();
      const quoteLines: string[] = [line.replace(/^\s*>\s?/u, "")];
      while (i + 1 < lines.length && /^\s*>\s?/u.test(lines[i + 1] ?? "")) {
        quoteLines.push((lines[++i] ?? "").replace(/^\s*>\s?/u, ""));
      }
      const bq = document.createElement("blockquote");
      for (const part of quoteLines.join("\n").split(/\n{2,}/u)) {
        const p = document.createElement("p");
        renderInline(p, part.replace(/\n/gu, " "));
        bq.append(p);
      }
      root.append(bq);
      continue;
    }

    // Nested ordered/unordered lists + GFM task checkboxes
    const listMatch = /^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/u.exec(line);
    if (listMatch) {
      const indent = (listMatch[1] ?? "").replace(/\t/gu, "  ").length;
      const tag: "ul" | "ol" = listMatch[3] ? "ol" : "ul";
      const content = listMatch[4] ?? "";

      while (listStack.length > 0) {
        const top = listStack[listStack.length - 1];
        if (!top) break;
        if (indent < top.indent) {
          listStack.pop();
        } else if (indent === top.indent && top.tag !== tag) {
          listStack.pop();
        } else {
          break;
        }
      }

      const top = listStack[listStack.length - 1];
      let targetList: HTMLElement;
      if (!top || indent > top.indent) {
        const nextList = document.createElement(tag);
        const parentItem = top?.list.lastElementChild;
        if (parentItem instanceof HTMLLIElement) {
          parentItem.append(nextList);
        } else {
          root.append(nextList);
        }
        listStack.push({ indent, tag, list: nextList });
        targetList = nextList;
      } else {
        targetList = top.list;
      }

      const li = document.createElement("li");
      const taskMatch = /^\[( |x|X)\]\s+(.*)$/u.exec(content);
      if (taskMatch && taskMatch[1] !== undefined) {
        li.className = "md-task-item";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.disabled = true;
        checkbox.checked = taskMatch[1].toLowerCase() === "x";
        checkbox.className = "md-task-checkbox";
        checkbox.setAttribute("aria-label", checkbox.checked ? "已完成任务" : "未完成任务");
        li.append(checkbox);
        renderInline(li, taskMatch[2] ?? "");
      } else {
        renderInline(li, content);
      }
      targetList.append(li);
      continue;
    }

    // Paragraph
    closeLists();
    const p = document.createElement("p");
    renderInline(p, line);
    root.append(p);
  }
  return root;
}

const INLINE_PATTERN =
  /(`[^`\n]+`|\[[^\]]+\]\([^\s)]+\)|\*\*\*[^*\n]+\*\*\*|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*|(?<![\w])_[^_\n]+_(?![\w]))/gu;

function renderInline(target: HTMLElement, source: string): void {
  let start = 0;
  for (const match of source.matchAll(INLINE_PATTERN)) {
    const index = match.index ?? 0;
    if (index > start) target.append(document.createTextNode(source.slice(start, index)));
    const text = match[0];
    if (text.startsWith("`")) {
      const code = document.createElement("code");
      code.textContent = text.slice(1, -1);
      target.append(code);
    } else if (text.startsWith("***") && text.endsWith("***") && text.length > 6) {
      const strong = document.createElement("strong");
      const em = document.createElement("em");
      renderInline(em, text.slice(3, -3));
      strong.append(em);
      target.append(strong);
    } else if ((text.startsWith("**") && text.endsWith("**")) || (text.startsWith("__") && text.endsWith("__"))) {
      const strong = document.createElement("strong");
      renderInline(strong, text.slice(2, -2));
      target.append(strong);
    } else if (text.startsWith("~~") && text.endsWith("~~")) {
      const del = document.createElement("del");
      renderInline(del, text.slice(2, -2));
      target.append(del);
    } else if ((text.startsWith("*") && text.endsWith("*")) || (text.startsWith("_") && text.endsWith("_"))) {
      const em = document.createElement("em");
      renderInline(em, text.slice(1, -1));
      target.append(em);
    } else if (text.startsWith("[")) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/u.exec(text);
      if (link && link[1] && link[2]) {
        try {
          const url = new URL(link[2]);
          if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
            throw new Error("Unsupported URL");
          }
          const a = document.createElement("a");
          renderInline(a, link[1]);
          a.href = url.href;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          target.append(a);
        } catch {
          target.append(document.createTextNode(text));
        }
      } else {
        target.append(document.createTextNode(text));
      }
    } else {
      target.append(document.createTextNode(text));
    }
    start = index + text.length;
  }
  if (start < source.length) target.append(document.createTextNode(source.slice(start)));
}

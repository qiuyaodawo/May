import { lexer, type Token, type Tokens } from "marked";
import { stripVTControlCharacters } from "node:util";
import stringWidth from "string-width";
import type { Component, RenderResult, RenderSize } from "./component.js";
import { highlightSyntax } from "./syntax-highlight.js";
import { sanitizeTerminalText } from "./text.js";
import { renderTextDocument, type TextDocumentLine } from "./text-selection.js";
import {
  DEFAULT_DARK_SYNTAX_THEME,
  DEFAULT_DARK_THEME,
  styleText,
  type MarkdownTheme,
  type SyntaxTheme,
  type TextStyle,
} from "./theme.js";

/** @experimental */
export interface MarkdownOptions {
  readonly colors?: boolean;
  readonly theme?: MarkdownTheme;
  readonly syntaxTheme?: SyntaxTheme;
  readonly sourceId?: string;
}

/**
 * Safe terminal Markdown rendering backed by Marked's lexer, not its HTML output.
 * @experimental
 */
export class Markdown implements Component {
  constructor(
    private readonly value: string | (() => string),
    private readonly options: MarkdownOptions = {},
  ) {}

  render(size: RenderSize): RenderResult {
    const source = typeof this.value === "function" ? this.value() : this.value;
    return renderTextDocument(renderMarkdownDocument(source, this.options), size, this.options);
  }
}

/** @experimental */
export function renderTerminalMarkdown(source: string, options: MarkdownOptions = {}): string {
  return renderMarkdownDocument(source, options)
    .map((line) => line.value)
    .join("\n");
}

/**
 * Render Markdown source into selectable terminal document lines.
 * @experimental
 */
export function renderMarkdownDocument(source: string, options: MarkdownOptions = {}): TextDocumentLine[] {
  const colors = options.colors ?? true;
  const theme = options.theme ?? DEFAULT_DARK_THEME.markdown;
  const syntaxTheme = options.syntaxTheme ?? DEFAULT_DARK_SYNTAX_THEME;
  const tokens = lexer(sanitizeTerminalText(source), { gfm: true, breaks: false });
  const document = renderBlocks(tokens, colors, theme, syntaxTheme);
  while (document.at(-1)?.value === "") document.pop();
  const last = document.at(-1);
  if (last !== undefined) {
    const value = last.value.trimEnd();
    document[document.length - 1] = {
      value,
      ...(last.copy === undefined
        ? {}
        : {
            copy: { start: last.copy.start, end: Math.min(last.copy.end, stripVTControlCharacters(value).length) },
          }),
    };
  }
  return document.length === 0 ? [{ value: "", copy: { start: 0, end: 0 } }] : document;
}

function renderBlocks(
  tokens: readonly Token[],
  colors: boolean,
  theme: MarkdownTheme,
  syntaxTheme: SyntaxTheme,
): TextDocumentLine[] {
  const blocks: TextDocumentLine[][] = [];
  for (const token of tokens) {
    let block: TextDocumentLine[] | undefined;
    switch (token.type) {
      case "space":
      case "def":
        break;
      case "heading": {
        const heading = token as Tokens.Heading;
        const marker = heading.depth <= 2 ? `${"#".repeat(heading.depth)} ` : "";
        block = copyLines(style(`${marker}${renderInline(heading.tokens, colors, theme)}`, theme.heading, colors));
        break;
      }
      case "paragraph":
        block = copyLines(renderInline((token as Tokens.Paragraph).tokens, colors, theme));
        break;
      case "text": {
        const text = token as Tokens.Text;
        block = copyLines(text.tokens === undefined ? text.text : renderInline(text.tokens, colors, theme));
        break;
      }
      case "code": {
        const code = token as Tokens.Code;
        const lang = code.lang?.trim() ?? "";
        const language = lang === "" ? "" : ` [${lang}]`;
        const label = style(`┌─ code${language}`, theme.codeBlockBorder, colors);
        const rawLines = code.text.split("\n");
        const highlighted = highlightSyntax(code.text, {
          ...(lang === "" ? {} : { language: lang }),
          syntaxTheme,
          baseStyle: theme.codeBlock,
          colors,
        });
        const body = rawLines.map((line, index) => ({
          value: `${style("│", theme.codeBlockBorder, colors)} ${highlighted[index] ?? style(line, theme.codeBlock, colors)}`,
          copy: { start: 2, end: 2 + line.length },
        }));
        block = [{ value: label }, ...body];
        break;
      }
      case "blockquote": {
        const quote = renderBlocks((token as Tokens.Blockquote).tokens, colors, theme, syntaxTheme);
        block = quote.map((line) => ({
          value: `${style("│", theme.quoteBorder, colors)} ${style(line.value, theme.quote, colors)}`,
          ...(line.copy === undefined ? {} : { copy: { start: line.copy.start + 2, end: line.copy.end + 2 } }),
        }));
        break;
      }
      case "list":
        block = renderList(token as Tokens.List, colors, theme, syntaxTheme);
        break;
      case "hr":
        block = [{ value: style("────────", theme.horizontalRule, colors) }];
        break;
      case "table":
        block = renderTable(token as Tokens.Table, colors, theme);
        break;
      case "html":
        block = copyLines(stripHtml((token as Tokens.HTML).text));
        break;
      default:
        block = "raw" in token ? copyLines(sanitizeTerminalText(String(token.raw))) : undefined;
        break;
    }
    if (block !== undefined && block.some((line) => line.value !== "")) blocks.push(block);
  }
  return blocks.flatMap((block, index) =>
    index === 0 ? block : [{ value: "", copy: { start: 0, end: 0 } }, ...block],
  );
}

function renderInline(tokens: readonly Token[], colors: boolean, theme: MarkdownTheme): string {
  return tokens
    .map((token) => {
      switch (token.type) {
        case "text": {
          const text = token as Tokens.Text;
          return text.tokens === undefined ? text.text : renderInline(text.tokens, colors, theme);
        }
        case "escape":
          return (token as Tokens.Escape).text;
        case "strong":
          return style(renderInline((token as Tokens.Strong).tokens, colors, theme), { bold: true }, colors);
        case "em":
          return style(renderInline((token as Tokens.Em).tokens, colors, theme), { italic: true }, colors);
        case "del":
          return style(renderInline((token as Tokens.Del).tokens, colors, theme), { strikethrough: true }, colors);
        case "codespan":
          return style((token as Tokens.Codespan).text, theme.code, colors);
        case "br":
          return "\n";
        case "link": {
          const link = token as Tokens.Link;
          const label = style(renderInline(link.tokens, colors, theme), theme.link, colors);
          return link.href === link.text ? label : `${label} ${style(`(${link.href})`, theme.linkUrl, colors)}`;
        }
        case "image": {
          const image = token as Tokens.Image;
          return `[image: ${image.text || "unnamed"}] (${image.href})`;
        }
        case "html":
          return stripHtml((token as Tokens.Tag).text);
        default:
          return "raw" in token ? sanitizeTerminalText(String(token.raw)) : "";
      }
    })
    .join("");
}

function renderList(
  list: Tokens.List,
  colors: boolean,
  theme: MarkdownTheme,
  syntaxTheme: SyntaxTheme,
): TextDocumentLine[] {
  const start = typeof list.start === "number" ? list.start : 1;
  return list.items.flatMap((item, index) => {
    const task = item.task ? `[${item.checked ? "x" : " "}] ` : "";
    const marker = list.ordered ? `${start + index}. ` : "• ";
    const body = renderBlocks(item.tokens, colors, theme, syntaxTheme);
    const continuation = " ".repeat(marker.length + task.length);
    return body.map((line, lineIndex) => {
      const prefix = lineIndex === 0 ? `${style(marker, theme.listBullet, colors)}${task}` : continuation;
      return {
        value: prefix + line.value,
        ...(line.copy === undefined
          ? {}
          : {
              copy: {
                start: line.copy.start === 0 ? 0 : line.copy.start + continuation.length,
                end: line.copy.end + continuation.length,
              },
            }),
      };
    });
  });
}

function renderTable(table: Tokens.Table, colors: boolean, theme: MarkdownTheme): TextDocumentLine[] {
  const columnCount = Math.max(table.header.length, ...table.rows.map((row) => row.length));
  if (columnCount === 0) return [];
  const headerCells = Array.from({ length: columnCount }, (_, index) => {
    const cell = table.header[index];
    return cell === undefined ? "" : singleLineCell(renderInline(cell.tokens, colors, theme));
  });
  const bodyRows = table.rows.map((row) =>
    Array.from({ length: columnCount }, (_, index) => {
      const cell = row[index];
      return cell === undefined ? "" : singleLineCell(renderInline(cell.tokens, colors, theme));
    }),
  );
  const widths = Array.from({ length: columnCount }, (_, col) =>
    Math.max(3, stringWidth(headerCells[col] ?? ""), ...bodyRows.map((row) => stringWidth(row[col] ?? ""))),
  );
  const border = (value: string) => style(value, theme.codeBlockBorder, colors);
  const horizontal = (left: string, join: string, right: string): TextDocumentLine => ({
    value: border(`${left}${widths.map((width) => "─".repeat(width + 2)).join(join)}${right}`),
  });
  const formatRow = (cells: readonly string[], isHeader: boolean): TextDocumentLine => {
    const formatted = cells.map((cell, index) => {
      const aligned = alignTableCell(cell, widths[index] ?? 3, table.align[index] ?? null);
      return isHeader ? style(aligned, { bold: true }, colors) : aligned;
    });
    const line = `${border("│")} ${formatted.join(` ${border("│")} `)} ${border("│")}`;
    return { value: line, copy: { start: 0, end: stripVTControlCharacters(line).length } };
  };
  return [
    horizontal("┌", "┬", "┐"),
    formatRow(headerCells, true),
    horizontal("├", "┼", "┤"),
    ...bodyRows.map((row) => formatRow(row, false)),
    horizontal("└", "┴", "┘"),
  ];
}

function singleLineCell(value: string): string {
  return value.replace(/\r?\n/gu, " ").trim();
}

function alignTableCell(value: string, width: number, align: "center" | "left" | "right" | null): string {
  const padding = Math.max(0, width - stringWidth(value));
  if (align === "right") return `${" ".repeat(padding)}${value}`;
  if (align === "center") {
    const left = Math.floor(padding / 2);
    return `${" ".repeat(left)}${value}${" ".repeat(padding - left)}`;
  }
  return `${value}${" ".repeat(padding)}`;
}

function copyLines(value: string): TextDocumentLine[] {
  return value
    .split("\n")
    .map((line) => ({ value: line, copy: { start: 0, end: stripVTControlCharacters(line).length } }));
}

function style(value: string, textStyle: TextStyle, enabled: boolean): string {
  return enabled ? styleText(value, textStyle) : value;
}

function stripHtml(value: string): string {
  return sanitizeTerminalText(value.replace(/<[^>]*>/gu, ""));
}

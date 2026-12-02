import { diffWordsWithSpace } from "diff";
import { stripVTControlCharacters } from "node:util";
import { sanitizeTerminalText } from "./text.js";
import type { TextDocumentLine } from "./text-selection.js";
import { mergeTextStyles, styleText, type TextStyle, type TuiTheme } from "./theme.js";
import { highlightSyntaxLine, inferSyntaxLanguageFromPath, normalizeSyntaxLanguage } from "./syntax-highlight.js";

/** @experimental */
export interface RenderDiffOptions {
  readonly language?: string;
  readonly path?: string;
  readonly intraLine?: boolean;
  readonly syntaxOnChanges?: boolean;
  readonly colors?: boolean;
}

/**
 * Render unified diff lines with optional syntax highlighting and intra-line word-diff emphasis.
 * @experimental
 */
export function renderHighlightedDiff(
  diff: string,
  theme: TuiTheme,
  options: RenderDiffOptions = {},
): TextDocumentLine[] {
  const lines = sanitizeTerminalText(diff).split("\n");
  const colors = options.colors ?? true;
  const intraLine = options.intraLine ?? true;
  const syntaxOnChanges = options.syntaxOnChanges ?? false;
  const language = normalizeSyntaxLanguage(options.language) ?? inferSyntaxLanguageFromPath(options.path);
  const border = colors ? styleText("  │", theme.border) : "  │";
  const output: TextDocumentLine[] = [];

  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (intraLine && isRemovalLine(line)) {
      const removedStart = index;
      while (index < lines.length && isRemovalLine(lines[index] ?? "")) index += 1;
      const addedStart = index;
      while (index < lines.length && isAdditionLine(lines[index] ?? "")) index += 1;
      const removed = lines.slice(removedStart, addedStart);
      const added = lines.slice(addedStart, index);
      if (added.length > 0 && removed.length === added.length && removed.length <= 24) {
        const renderedRemoved: TextDocumentLine[] = [];
        const renderedAdded: TextDocumentLine[] = [];
        for (let pair = 0; pair < removed.length; pair++) {
          const oldLine = removed[pair] ?? "";
          const newLine = added[pair] ?? "";
          const wordDiff = highlightWordDiffPair(oldLine, newLine, theme, colors);
          if (wordDiff === undefined) {
            renderedRemoved.push(renderSingleDiffLine(oldLine, border, theme, language, colors, syntaxOnChanges));
            renderedAdded.push(renderSingleDiffLine(newLine, border, theme, language, colors, syntaxOnChanges));
          } else {
            renderedRemoved.push(copyLine(`${border} ${wordDiff.removedStyled}`, 4));
            renderedAdded.push(copyLine(`${border} ${wordDiff.addedStyled}`, 4));
          }
        }
        output.push(...renderedRemoved, ...renderedAdded);
        continue;
      }
      for (const item of removed)
        output.push(renderSingleDiffLine(item, border, theme, language, colors, syntaxOnChanges));
      for (const item of added)
        output.push(renderSingleDiffLine(item, border, theme, language, colors, syntaxOnChanges));
      continue;
    }
    output.push(renderSingleDiffLine(line, border, theme, language, colors, syntaxOnChanges));
    index += 1;
  }
  return output;
}

function renderSingleDiffLine(
  line: string,
  border: string,
  theme: TuiTheme,
  language: string | undefined,
  colors: boolean,
  syntaxOnChanges: boolean,
): TextDocumentLine {
  if (!colors) return copyLine(`${border} ${line}`, 4);
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@") || line.startsWith("diff ")) {
    return copyLine(`${border} ${styleText(line, theme.muted)}`, 4);
  }
  if (line.startsWith("+")) {
    return copyLine(
      `${border} ${renderSignedCodeLine("+", line.slice(1), theme.diffAdded, theme, syntaxOnChanges ? language : undefined)}`,
      4,
    );
  }
  if (line.startsWith("-")) {
    return copyLine(
      `${border} ${renderSignedCodeLine("-", line.slice(1), theme.diffRemoved, theme, syntaxOnChanges ? language : undefined)}`,
      4,
    );
  }
  if (line.startsWith(" ") && language !== undefined) {
    const highlighted = highlightSyntaxLine(line.slice(1), {
      language,
      theme,
      baseStyle: theme.diffContext,
      colors: true,
    });
    return copyLine(`${border} ${styleText(" ", theme.diffContext)}${highlighted}`, 4);
  }
  return copyLine(`${border} ${styleText(line, theme.diffContext)}`, 4);
}

function renderSignedCodeLine(
  sign: "+" | "-",
  content: string,
  lineStyle: TextStyle,
  theme: TuiTheme,
  language: string | undefined,
): string {
  if (language === undefined || content === "") return styleText(`${sign}${content}`, lineStyle);
  const highlighted = highlightSyntaxLine(content, {
    language,
    theme,
    baseStyle: lineStyle,
    colors: true,
  });
  if (highlighted === styleText(content, lineStyle)) return styleText(`${sign}${content}`, lineStyle);
  return `${styleText(sign, lineStyle)}${highlighted}`;
}

function highlightWordDiffPair(
  oldLine: string,
  newLine: string,
  theme: TuiTheme,
  colors: boolean,
): { readonly removedStyled: string; readonly addedStyled: string } | undefined {
  if (!colors) return { removedStyled: oldLine, addedStyled: newLine };
  const changes = diffWordsWithSpace(oldLine.slice(1), newLine.slice(1));
  const hasSharedContext = changes.some((part) => !part.added && !part.removed && part.value.trim() !== "");
  if (!hasSharedContext) return undefined;
  const removedEmphasized = mergeTextStyles(theme.diffRemoved, { bold: true, underline: true });
  const addedEmphasized = mergeTextStyles(theme.diffAdded, { bold: true, underline: true });
  let removedBody = "";
  let addedBody = "";
  for (const part of changes) {
    if (part.removed) {
      removedBody += styleText(part.value, removedEmphasized);
    } else if (part.added) {
      addedBody += styleText(part.value, addedEmphasized);
    } else {
      removedBody += styleText(part.value, theme.diffRemoved);
      addedBody += styleText(part.value, theme.diffAdded);
    }
  }
  return {
    removedStyled: `${styleText("-", theme.diffRemoved)}${removedBody}`,
    addedStyled: `${styleText("+", theme.diffAdded)}${addedBody}`,
  };
}

function isRemovalLine(line: string): boolean {
  return line.startsWith("-") && !line.startsWith("---");
}

function isAdditionLine(line: string): boolean {
  return line.startsWith("+") && !line.startsWith("+++");
}

function copyLine(value: string, start = 0, end = stripVTControlCharacters(value).length): TextDocumentLine {
  return { value, copy: { start, end } };
}

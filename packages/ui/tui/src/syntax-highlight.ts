import {
  DEFAULT_DARK_SYNTAX_THEME,
  mergeTextStyles,
  styleText,
  type SyntaxTheme,
  type TextStyle,
  type TuiTheme,
} from "./theme.js";
import {
  inferSyntaxLanguageFromPath,
  normalizeSyntaxLanguage,
  SYNTAX_BUILTIN_TYPES,
  SYNTAX_CONSTANTS,
  SYNTAX_KEYWORDS,
  type CodeSyntaxLanguage,
  type SyntaxLanguage,
} from "./syntax-languages.js";
import {
  coalesceTokens,
  scanQuoted,
  tokenizeDiffLine,
  tokenizeHtmlLine,
  tokenizeJsonLine,
  tokenizeYamlLine,
  type SyntaxLineState,
  type SyntaxToken,
  type SyntaxTokenKind,
} from "./syntax-markup.js";

export { inferSyntaxLanguageFromPath, normalizeSyntaxLanguage, type SyntaxLanguage } from "./syntax-languages.js";
export type { SyntaxToken, SyntaxTokenKind } from "./syntax-markup.js";

/** @experimental */
export interface SyntaxHighlightOptions {
  readonly language?: string;
  readonly path?: string;
  readonly theme?: TuiTheme;
  readonly syntaxTheme?: SyntaxTheme;
  readonly baseStyle?: TextStyle;
  readonly colors?: boolean;
}

/**
 * Tokenize a single line of source code for a given syntax language.
 * @experimental
 */
export function tokenizeSyntaxLine(line: string, language: SyntaxLanguage): readonly SyntaxToken[] {
  return tokenizeLineWithState(line, language, "normal").tokens;
}

/**
 * Tokenize a multi-line source snippet while preserving block comments and multi-line strings.
 * @experimental
 */
export function tokenizeSyntax(source: string, language: SyntaxLanguage): readonly (readonly SyntaxToken[])[] {
  const lines = source.split("\n");
  const result: Array<readonly SyntaxToken[]> = [];
  let state: SyntaxLineState = "normal";
  for (const line of lines) {
    const step = tokenizeLineWithState(line, language, state);
    result.push(step.tokens);
    state = step.state;
  }
  return result;
}

/**
 * Apply terminal ANSI syntax highlighting to a single line of code.
 * @experimental
 */
export function highlightSyntaxLine(line: string, options: SyntaxHighlightOptions = {}): string {
  return highlightSyntax(line, options)[0] ?? line;
}

/**
 * Apply terminal ANSI syntax highlighting to multi-line code and return styled lines.
 * @experimental
 */
export function highlightSyntax(source: string, options: SyntaxHighlightOptions = {}): readonly string[] {
  const lines = source.split("\n");
  if (options.colors === false) return lines;
  const language = normalizeSyntaxLanguage(options.language) ?? inferSyntaxLanguageFromPath(options.path);
  if (language === undefined) {
    return options.baseStyle === undefined ? lines : lines.map((line) => styleText(line, options.baseStyle));
  }
  const syntaxTheme = options.syntaxTheme ?? options.theme?.syntax ?? DEFAULT_DARK_SYNTAX_THEME;
  const tokenized = tokenizeSyntax(source, language);
  return tokenized.map((tokens) =>
    tokens.map((token) => renderSyntaxToken(token, syntaxTheme, options.theme, options.baseStyle)).join(""),
  );
}

function renderSyntaxToken(
  token: SyntaxToken,
  syntax: SyntaxTheme,
  theme: TuiTheme | undefined,
  baseStyle: TextStyle | undefined,
): string {
  if (token.text === "") return "";
  const tokenStyle = styleForTokenKind(token.kind, syntax, theme);
  if (tokenStyle === undefined) {
    return baseStyle === undefined ? token.text : styleText(token.text, baseStyle);
  }
  const merged = baseStyle === undefined ? tokenStyle : mergeTextStyles(baseStyle, tokenStyle);
  return styleText(token.text, merged);
}

function styleForTokenKind(
  kind: SyntaxTokenKind,
  syntax: SyntaxTheme,
  theme: TuiTheme | undefined,
): TextStyle | undefined {
  switch (kind) {
    case "plain":
      return undefined;
    case "keyword":
      return syntax.keyword;
    case "string":
      return syntax.string;
    case "comment":
      return syntax.comment;
    case "number":
      return syntax.number;
    case "type":
      return syntax.type;
    case "function":
      return syntax.function;
    case "operator":
      return syntax.operator;
    case "punctuation":
      return syntax.punctuation;
    case "property":
      return syntax.property;
    case "constant":
      return syntax.constant;
    case "diffAdded":
      return theme?.diffAdded ?? syntax.string;
    case "diffRemoved":
      return theme?.diffRemoved ?? { foreground: "brightRed" };
    case "diffMeta":
      return theme?.muted ?? syntax.comment;
  }
}

function tokenizeLineWithState(
  line: string,
  language: SyntaxLanguage,
  initialState: SyntaxLineState,
): { readonly tokens: readonly SyntaxToken[]; readonly state: SyntaxLineState } {
  if (language === "diff") return { tokens: tokenizeDiffLine(line), state: "normal" };
  if (language === "json") return { tokens: tokenizeJsonLine(line), state: "normal" };
  if (language === "yaml") return { tokens: tokenizeYamlLine(line), state: "normal" };
  if (language === "html") return tokenizeHtmlLine(line, initialState);
  return tokenizeCodeLine(line, language, initialState);
}

function tokenizeCodeLine(
  line: string,
  language: CodeSyntaxLanguage,
  initialState: SyntaxLineState,
): { readonly tokens: readonly SyntaxToken[]; readonly state: SyntaxLineState } {
  const tokens: SyntaxToken[] = [];
  let state = initialState;
  let index = 0;
  const keywords = SYNTAX_KEYWORDS[language];
  const hashComments = language === "python" || language === "bash";
  const dashComments = language === "sql";
  const slashComments =
    language === "typescript" || language === "javascript" || language === "rust" || language === "go";
  const blockComments = slashComments || language === "css" || language === "sql";

  while (index < line.length) {
    if (state === "block-comment") {
      const end = line.indexOf("*/", index);
      if (end < 0) {
        tokens.push({ kind: "comment", text: line.slice(index) });
        return { tokens: coalesceTokens(tokens), state };
      }
      tokens.push({ kind: "comment", text: line.slice(index, end + 2) });
      index = end + 2;
      state = "normal";
      continue;
    }
    if (state === "py-triple-double" || state === "py-triple-single") {
      const delimiter = state === "py-triple-double" ? '"""' : "'''";
      const end = line.indexOf(delimiter, index);
      if (end < 0) {
        tokens.push({ kind: "string", text: line.slice(index) });
        return { tokens: coalesceTokens(tokens), state };
      }
      tokens.push({ kind: "string", text: line.slice(index, end + 3) });
      index = end + 3;
      state = "normal";
      continue;
    }
    if (state === "template") {
      const end = scanBacktick(line, index);
      if (end < 0) {
        tokens.push({ kind: "string", text: line.slice(index) });
        return { tokens: coalesceTokens(tokens), state };
      }
      tokens.push({ kind: "string", text: line.slice(index, end) });
      index = end;
      state = "normal";
      continue;
    }

    const ch = line[index];
    if (ch === undefined) break;
    if (/\s/u.test(ch)) {
      const start = index;
      while (index < line.length && /\s/u.test(line[index] ?? "")) index += 1;
      tokens.push({ kind: "plain", text: line.slice(start, index) });
      continue;
    }
    if (slashComments && ch === "/" && line[index + 1] === "/") {
      tokens.push({ kind: "comment", text: line.slice(index) });
      break;
    }
    if (blockComments && ch === "/" && line[index + 1] === "*") {
      const end = line.indexOf("*/", index + 2);
      if (end < 0) {
        tokens.push({ kind: "comment", text: line.slice(index) });
        return { tokens: coalesceTokens(tokens), state: "block-comment" };
      }
      tokens.push({ kind: "comment", text: line.slice(index, end + 2) });
      index = end + 2;
      continue;
    }
    if (hashComments && ch === "#") {
      tokens.push({ kind: "comment", text: line.slice(index) });
      break;
    }
    if (dashComments && ch === "-" && line[index + 1] === "-") {
      tokens.push({ kind: "comment", text: line.slice(index) });
      break;
    }
    if (language === "python" && (line.startsWith('"""', index) || line.startsWith("'''", index))) {
      const delimiter = line.slice(index, index + 3);
      const end = line.indexOf(delimiter, index + 3);
      if (end < 0) {
        tokens.push({ kind: "string", text: line.slice(index) });
        return {
          tokens: coalesceTokens(tokens),
          state: delimiter === '"""' ? "py-triple-double" : "py-triple-single",
        };
      }
      tokens.push({ kind: "string", text: line.slice(index, end + 3) });
      index = end + 3;
      continue;
    }
    if (ch === "`" && (language === "typescript" || language === "javascript" || language === "go")) {
      const end = scanBacktick(line, index + 1);
      if (end < 0) {
        tokens.push({ kind: "string", text: line.slice(index) });
        return { tokens: coalesceTokens(tokens), state: "template" };
      }
      tokens.push({ kind: "string", text: line.slice(index, end) });
      index = end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (language === "rust" && ch === "'" && /^'[a-zA-Z_]\w*(?!')/u.test(line.slice(index))) {
        const lifetime = /^'[a-zA-Z_]\w*/u.exec(line.slice(index));
        if (lifetime !== null) {
          tokens.push({ kind: "type", text: lifetime[0] });
          index += lifetime[0].length;
          continue;
        }
      }
      const end = scanQuoted(line, index, ch);
      tokens.push({ kind: "string", text: line.slice(index, end) });
      index = end;
      continue;
    }
    if (language === "css" && ch === "@" && /^@[a-zA-Z-]+/u.test(line.slice(index))) {
      const atRule = /^@[a-zA-Z-]+/u.exec(line.slice(index));
      if (atRule !== null) {
        tokens.push({ kind: "keyword", text: atRule[0] });
        index += atRule[0].length;
        continue;
      }
    }
    if (language === "css" && ch === "#" && /^#[\da-fA-F]{3,8}\b/u.test(line.slice(index))) {
      const hex = /^#[\da-fA-F]{3,8}/u.exec(line.slice(index));
      if (hex !== null) {
        tokens.push({ kind: "constant", text: hex[0] });
        index += hex[0].length;
        continue;
      }
    }
    if (language === "bash" && ch === "$") {
      const variable = /^\$(?:\{[^}]+\}|[a-zA-Z_]\w*|[0-9?*@$#-])/u.exec(line.slice(index));
      if (variable !== null) {
        tokens.push({ kind: "property", text: variable[0] });
        index += variable[0].length;
        continue;
      }
    }
    if (/[0-9]/u.test(ch)) {
      const num =
        /^(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?(?:n|px|em|rem|vh|vw|%)?)/u.exec(
          line.slice(index),
        );
      if (num !== null) {
        tokens.push({ kind: "number", text: num[0] });
        index += num[0].length;
        continue;
      }
    }
    if (/[a-zA-Z_$]/u.test(ch)) {
      const wordMatch = /^[a-zA-Z_$][\w$-]*/u.exec(line.slice(index));
      if (wordMatch !== null) {
        const raw = language === "css" ? wordMatch[0] : (wordMatch[0].split("-")[0] ?? wordMatch[0]);
        const nextChar = line[index + raw.length];
        const kind = classifyIdentifier(raw, language, keywords, nextChar);
        tokens.push({ kind, text: raw });
        index += raw.length;
        continue;
      }
    }
    if ("=+-*/<>!&|^~%?:".includes(ch)) {
      const op = /^(?:===|!==|=>|->|::|\.\.\.|<=|>=|==|!=|&&|\|\||\?\?|[=+-/*<>!&|^~%?:])/u.exec(line.slice(index));
      const text = op?.[0] ?? ch;
      tokens.push({ kind: "operator", text });
      index += text.length;
      continue;
    }
    if ("()[]{}.,;@".includes(ch)) {
      tokens.push({ kind: "punctuation", text: ch });
      index += 1;
      continue;
    }
    tokens.push({ kind: "plain", text: ch });
    index += 1;
  }
  return { tokens: coalesceTokens(tokens), state };
}

function classifyIdentifier(
  word: string,
  language: CodeSyntaxLanguage,
  keywords: ReadonlySet<string>,
  nextChar: string | undefined,
): SyntaxTokenKind {
  const lookup = language === "sql" ? word.toLowerCase() : word;
  if (keywords.has(lookup)) return "keyword";
  if (SYNTAX_CONSTANTS.has(word)) return "constant";
  if (SYNTAX_BUILTIN_TYPES.has(language === "sql" ? lookup : word)) return "type";
  if (language === "css" && nextChar === ":") return "property";
  if (nextChar === "(" || (language === "rust" && nextChar === "!")) return "function";
  if (/^[A-Z][a-zA-Z0-9_]*$/u.test(word) && /[a-z]/u.test(word)) return "type";
  if (/^[A-Z][A-Z0-9_]{2,}$/u.test(word)) return "constant";
  return "plain";
}

function scanBacktick(text: string, start: number): number {
  let index = start;
  while (index < text.length) {
    const ch = text[index];
    if (ch === "\\") {
      index += 2;
      continue;
    }
    if (ch === "`") return index + 1;
    index += 1;
  }
  return -1;
}

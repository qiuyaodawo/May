import { SYNTAX_CONSTANTS } from "./syntax-languages.js";

/** @experimental */
export type SyntaxTokenKind =
  | "plain"
  | "keyword"
  | "string"
  | "comment"
  | "number"
  | "type"
  | "function"
  | "operator"
  | "punctuation"
  | "property"
  | "constant"
  | "diffAdded"
  | "diffRemoved"
  | "diffMeta";

/** @experimental */
export interface SyntaxToken {
  readonly kind: SyntaxTokenKind;
  readonly text: string;
}

export type SyntaxLineState =
  "normal" | "block-comment" | "html-comment" | "py-triple-double" | "py-triple-single" | "template";

export function tokenizeDiffLine(line: string): readonly SyntaxToken[] {
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@") || line.startsWith("diff ")) {
    return [{ kind: "diffMeta", text: line }];
  }
  if (line.startsWith("+")) return [{ kind: "diffAdded", text: line }];
  if (line.startsWith("-")) return [{ kind: "diffRemoved", text: line }];
  return [{ kind: "plain", text: line }];
}

export function tokenizeJsonLine(line: string): readonly SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let index = 0;
  while (index < line.length) {
    const ch = line[index];
    if (ch === undefined) break;
    if (ch === "/" && line[index + 1] === "/") {
      tokens.push({ kind: "comment", text: line.slice(index) });
      break;
    }
    if (ch === '"') {
      const end = scanQuoted(line, index, '"');
      const slice = line.slice(index, end);
      const after = line.slice(end).trimStart();
      tokens.push({ kind: after.startsWith(":") ? "property" : "string", text: slice });
      index = end;
      continue;
    }
    if (/[-\d]/u.test(ch)) {
      const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/u.exec(line.slice(index));
      if (match !== null) {
        tokens.push({ kind: "number", text: match[0] });
        index += match[0].length;
        continue;
      }
    }
    if (/[a-z]/iu.test(ch)) {
      const match = /^[a-zA-Z_]\w*/u.exec(line.slice(index));
      if (match !== null) {
        const word = match[0];
        tokens.push({ kind: SYNTAX_CONSTANTS.has(word) ? "constant" : "plain", text: word });
        index += word.length;
        continue;
      }
    }
    if ("{}[]:,".includes(ch)) {
      tokens.push({ kind: "punctuation", text: ch });
      index += 1;
      continue;
    }
    tokens.push({ kind: "plain", text: ch });
    index += 1;
  }
  return coalesceTokens(tokens);
}

export function tokenizeYamlLine(line: string): readonly SyntaxToken[] {
  const commentIndex = findYamlComment(line);
  const body = commentIndex < 0 ? line : line.slice(0, commentIndex);
  const comment = commentIndex < 0 ? "" : line.slice(commentIndex);
  const tokens: SyntaxToken[] = [];
  const keyMatch = /^(\s*(?:-\s+)?)([^:#\n][^:\n]*)(:)(.*)$/u.exec(body);
  if (keyMatch !== null) {
    const lead = keyMatch[1] ?? "";
    const key = keyMatch[2] ?? "";
    const colon = keyMatch[3] ?? ":";
    const rest = keyMatch[4] ?? "";
    if (lead !== "") tokens.push({ kind: lead.includes("-") ? "operator" : "plain", text: lead });
    tokens.push({ kind: "property", text: key });
    tokens.push({ kind: "punctuation", text: colon });
    if (rest !== "") tokens.push(...tokenizeYamlValue(rest));
  } else if (body !== "") {
    tokens.push(...tokenizeYamlValue(body));
  }
  if (comment !== "") tokens.push({ kind: "comment", text: comment });
  return coalesceTokens(tokens);
}

export function tokenizeHtmlLine(
  line: string,
  initialState: SyntaxLineState,
): { readonly tokens: readonly SyntaxToken[]; readonly state: SyntaxLineState } {
  const tokens: SyntaxToken[] = [];
  let state = initialState;
  let index = 0;
  while (index < line.length) {
    if (state === "html-comment") {
      const end = line.indexOf("-->", index);
      if (end < 0) {
        tokens.push({ kind: "comment", text: line.slice(index) });
        return { tokens: coalesceTokens(tokens), state };
      }
      tokens.push({ kind: "comment", text: line.slice(index, end + 3) });
      index = end + 3;
      state = "normal";
      continue;
    }
    if (line.startsWith("<!--", index)) {
      const end = line.indexOf("-->", index + 4);
      if (end < 0) {
        tokens.push({ kind: "comment", text: line.slice(index) });
        return { tokens: coalesceTokens(tokens), state: "html-comment" };
      }
      tokens.push({ kind: "comment", text: line.slice(index, end + 3) });
      index = end + 3;
      continue;
    }
    if (line[index] === "<") {
      const close = line.indexOf(">", index);
      const segment = close < 0 ? line.slice(index) : line.slice(index, close + 1);
      tokens.push(...tokenizeHtmlTag(segment));
      index += segment.length;
      continue;
    }
    const nextTag = line.indexOf("<", index);
    const end = nextTag < 0 ? line.length : nextTag;
    tokens.push({ kind: "plain", text: line.slice(index, end) });
    index = end;
  }
  return { tokens: coalesceTokens(tokens), state };
}

export function scanQuoted(text: string, start: number, quote: string): number {
  let index = start + 1;
  while (index < text.length) {
    const ch = text[index];
    if (ch === "\\") {
      index += 2;
      continue;
    }
    if (ch === quote) return index + 1;
    index += 1;
  }
  return text.length;
}

export function coalesceTokens(tokens: readonly SyntaxToken[]): readonly SyntaxToken[] {
  const merged: SyntaxToken[] = [];
  for (const token of tokens) {
    if (token.text === "") continue;
    const last = merged.at(-1);
    if (last !== undefined && last.kind === token.kind) {
      merged[merged.length - 1] = { kind: last.kind, text: last.text + token.text };
    } else {
      merged.push(token);
    }
  }
  return merged;
}

function tokenizeYamlValue(value: string): readonly SyntaxToken[] {
  const trimmed = value.trim();
  if (trimmed === "") return [{ kind: "plain", text: value }];
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return [{ kind: "string", text: value }];
  }
  if (/^(?:true|false|null|~)$/iu.test(trimmed)) return [{ kind: "constant", text: value }];
  if (/^-?\d+(?:\.\d+)?$/u.test(trimmed)) return [{ kind: "number", text: value }];
  return [{ kind: "string", text: value }];
}

function findYamlComment(line: string): number {
  let quote: string | undefined;
  for (let index = 0; index < line.length; index++) {
    const ch = line[index];
    if (quote !== undefined) {
      if (ch === "\\" && quote === '"') {
        index += 1;
        continue;
      }
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#" && (index === 0 || line[index - 1] === " " || line[index - 1] === "\t")) return index;
  }
  return -1;
}

function tokenizeHtmlTag(tag: string): readonly SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let index = 0;
  const head = /^<\/?[a-zA-Z][\w:-]*/u.exec(tag);
  if (head !== null) {
    const raw = head[0];
    const prefix = raw.startsWith("</") ? "</" : "<";
    tokens.push({ kind: "punctuation", text: prefix });
    tokens.push({ kind: "keyword", text: raw.slice(prefix.length) });
    index = raw.length;
  }
  while (index < tag.length) {
    const ch = tag[index];
    if (ch === undefined) break;
    if (ch === '"' || ch === "'") {
      const end = scanQuoted(tag, index, ch);
      tokens.push({ kind: "string", text: tag.slice(index, end) });
      index = end;
      continue;
    }
    if (ch === "=" || ch === "/" || ch === ">") {
      tokens.push({ kind: ch === "=" ? "operator" : "punctuation", text: ch });
      index += 1;
      continue;
    }
    if (/[a-zA-Z_:-]/u.test(ch)) {
      const attr = /^[a-zA-Z_:-][\w.:-]*/u.exec(tag.slice(index));
      if (attr !== null) {
        tokens.push({ kind: "property", text: attr[0] });
        index += attr[0].length;
        continue;
      }
    }
    tokens.push({ kind: "plain", text: ch });
    index += 1;
  }
  return tokens;
}

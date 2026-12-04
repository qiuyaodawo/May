/** @experimental */
export type SyntaxTokenKind =
  | "plain"
  | "keyword"
  | "string"
  | "number"
  | "comment"
  | "type"
  | "func"
  | "prop"
  | "op"
  | "tag"
  | "attr"
  | "add"
  | "del"
  | "hunk";

/** @experimental */
export interface SyntaxToken {
  readonly kind: SyntaxTokenKind;
  readonly text: string;
}

type LangFamily = "js" | "py" | "rust" | "go" | "json" | "bash" | "yaml" | "html" | "css" | "sql" | "diff" | "plain";

const EXT_TO_LANG: Readonly<Record<string, string>> = {
  ts: "ts",
  tsx: "tsx",
  mts: "ts",
  cts: "ts",
  js: "js",
  jsx: "jsx",
  mjs: "js",
  cjs: "js",
  py: "python",
  pyi: "python",
  rs: "rust",
  go: "go",
  json: "json",
  jsonc: "json",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  ps1: "bash",
  yml: "yaml",
  yaml: "yaml",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  css: "css",
  scss: "css",
  sql: "sql",
  diff: "diff",
  patch: "diff",
};

const KEYWORDS: Readonly<
  Record<Exclude<LangFamily, "json" | "yaml" | "html" | "css" | "diff" | "plain">, ReadonlySet<string>>
> = {
  js: new Set([
    "async",
    "await",
    "break",
    "case",
    "catch",
    "class",
    "const",
    "continue",
    "debugger",
    "default",
    "delete",
    "do",
    "else",
    "enum",
    "export",
    "extends",
    "false",
    "finally",
    "for",
    "from",
    "function",
    "if",
    "implements",
    "import",
    "in",
    "instanceof",
    "interface",
    "let",
    "new",
    "null",
    "of",
    "private",
    "protected",
    "public",
    "readonly",
    "return",
    "static",
    "super",
    "switch",
    "this",
    "throw",
    "true",
    "try",
    "type",
    "typeof",
    "undefined",
    "var",
    "void",
    "while",
    "yield",
    "as",
    "is",
    "keyof",
    "satisfies",
    "declare",
    "namespace",
    "abstract",
    "override",
  ]),
  py: new Set([
    "False",
    "None",
    "True",
    "and",
    "as",
    "assert",
    "async",
    "await",
    "break",
    "class",
    "continue",
    "def",
    "del",
    "elif",
    "else",
    "except",
    "finally",
    "for",
    "from",
    "global",
    "if",
    "import",
    "in",
    "is",
    "lambda",
    "match",
    "nonlocal",
    "not",
    "or",
    "pass",
    "raise",
    "return",
    "try",
    "while",
    "with",
    "yield",
    "case",
  ]),
  rust: new Set([
    "as",
    "async",
    "await",
    "break",
    "const",
    "continue",
    "crate",
    "dyn",
    "else",
    "enum",
    "extern",
    "false",
    "fn",
    "for",
    "if",
    "impl",
    "in",
    "let",
    "loop",
    "match",
    "mod",
    "move",
    "mut",
    "pub",
    "ref",
    "return",
    "self",
    "Self",
    "static",
    "struct",
    "super",
    "trait",
    "true",
    "type",
    "unsafe",
    "use",
    "where",
    "while",
  ]),
  go: new Set([
    "break",
    "case",
    "chan",
    "const",
    "continue",
    "default",
    "defer",
    "else",
    "fallthrough",
    "false",
    "for",
    "func",
    "go",
    "goto",
    "if",
    "import",
    "interface",
    "iota",
    "map",
    "nil",
    "package",
    "range",
    "return",
    "select",
    "struct",
    "switch",
    "true",
    "type",
    "var",
  ]),
  bash: new Set([
    "if",
    "then",
    "else",
    "elif",
    "fi",
    "for",
    "while",
    "until",
    "do",
    "done",
    "case",
    "esac",
    "in",
    "function",
    "select",
    "return",
    "export",
    "local",
    "readonly",
    "unset",
    "set",
    "shift",
    "exit",
    "true",
    "false",
    "source",
  ]),
  sql: new Set([
    "select",
    "from",
    "where",
    "insert",
    "into",
    "values",
    "update",
    "set",
    "delete",
    "create",
    "table",
    "alter",
    "drop",
    "index",
    "view",
    "join",
    "inner",
    "left",
    "right",
    "outer",
    "full",
    "on",
    "as",
    "and",
    "or",
    "not",
    "null",
    "is",
    "in",
    "like",
    "between",
    "order",
    "by",
    "group",
    "having",
    "limit",
    "offset",
    "distinct",
    "union",
    "all",
    "case",
    "when",
    "then",
    "else",
    "end",
    "primary",
    "key",
    "foreign",
    "references",
    "unique",
    "default",
    "with",
    "asc",
    "desc",
    "true",
    "false",
  ]),
};

function resolveFamily(language?: string): LangFamily {
  const norm = (language ?? "").trim().toLowerCase();
  if (!norm) return "plain";
  if (["ts", "typescript", "tsx", "js", "javascript", "jsx", "mjs", "cjs"].includes(norm)) return "js";
  if (["py", "python", "py3"].includes(norm)) return "py";
  if (["rs", "rust"].includes(norm)) return "rust";
  if (["go", "golang"].includes(norm)) return "go";
  if (["json", "jsonc"].includes(norm)) return "json";
  if (["sh", "bash", "zsh", "shell", "console", "powershell", "ps1"].includes(norm)) return "bash";
  if (["yaml", "yml"].includes(norm)) return "yaml";
  if (["html", "htm", "xml", "svg"].includes(norm)) return "html";
  if (["css", "scss", "less"].includes(norm)) return "css";
  if (["sql", "sqlite", "postgres", "postgresql", "mysql"].includes(norm)) return "sql";
  if (["diff", "patch"].includes(norm)) return "diff";
  return "plain";
}

/** @experimental */
export function detectLanguageFromPath(filePath: string): string {
  const base = filePath.split(/[\\/]/u).at(-1) ?? "";
  const dot = base.lastIndexOf(".");
  if (dot < 0) return "";
  const ext = base.slice(dot + 1).toLowerCase();
  return EXT_TO_LANG[ext] ?? "";
}

function pushToken(out: SyntaxToken[], kind: SyntaxTokenKind, text: string): void {
  if (!text) return;
  const prev = out.at(-1);
  if (prev && prev.kind === kind) {
    out[out.length - 1] = { kind, text: prev.text + text };
  } else {
    out.push({ kind, text });
  }
}

function tokenizeDiff(code: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  const lines = code.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const suffix = i < lines.length - 1 ? "\n" : "";
    let kind: SyntaxTokenKind = "plain";
    if (line.startsWith("@@")) kind = "hunk";
    else if (line.startsWith("+++") || line.startsWith("---")) kind = "comment";
    else if (line.startsWith("+")) kind = "add";
    else if (line.startsWith("-")) kind = "del";
    pushToken(out, kind, line + suffix);
  }
  return out;
}

function tokenizeJson(code: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  const pattern =
    /"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\/\/[^\n]*/g;
  let cursor = 0;
  for (const match of code.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) pushToken(out, "plain", code.slice(cursor, index));
    const text = match[0];
    let kind: SyntaxTokenKind = "plain";
    if (text.startsWith("//")) kind = "comment";
    else if (text.startsWith('"')) {
      const rest = code.slice(index + text.length);
      kind = /^\s*:/u.test(rest) ? "prop" : "string";
    } else if (text === "true" || text === "false" || text === "null") kind = "keyword";
    else kind = "number";
    pushToken(out, kind, text);
    cursor = index + text.length;
  }
  if (cursor < code.length) pushToken(out, "plain", code.slice(cursor));
  return out;
}

function tokenizeYaml(code: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  const lines = code.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const suffix = i < lines.length - 1 ? "\n" : "";
    const commentIdx = line.search(/(?:^|\s)#/u);
    const body = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
    const comment = commentIdx >= 0 ? line.slice(commentIdx) : "";
    const kv = /^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+)(\s*:)(.*)$/u.exec(body);
    if (kv) {
      pushToken(out, "plain", kv[1] ?? "");
      pushToken(out, "prop", kv[2] ?? "");
      pushToken(out, "op", kv[3] ?? "");
      const val = kv[4] ?? "";
      const trimmed = val.trim();
      if (/^(?:true|false|null|~)$/iu.test(trimmed)) pushToken(out, "keyword", val);
      else if (/^-?\d+(?:\.\d+)?$/u.test(trimmed)) pushToken(out, "number", val);
      else if (/^["'].*["']$/u.test(trimmed)) pushToken(out, "string", val);
      else pushToken(out, "plain", val);
    } else {
      pushToken(out, "plain", body);
    }
    if (comment) pushToken(out, "comment", comment);
    if (suffix) pushToken(out, "plain", suffix);
  }
  return out;
}

function tokenizeHtml(code: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  const pattern =
    /<!--[\s\S]*?-->|<\/?[A-Za-z][A-Za-z0-9:-]*|\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?==)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/>|>/g;
  let cursor = 0;
  for (const match of code.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) pushToken(out, "plain", code.slice(cursor, index));
    const text = match[0];
    let kind: SyntaxTokenKind = "plain";
    if (text.startsWith("<!--")) kind = "comment";
    else if (text.startsWith("<") || text === ">" || text === "/>") kind = "tag";
    else if (text.startsWith('"') || text.startsWith("'")) kind = "string";
    else kind = "attr";
    pushToken(out, kind, text);
    cursor = index + text.length;
  }
  if (cursor < code.length) pushToken(out, "plain", code.slice(cursor));
  return out;
}

function tokenizeCss(code: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  const pattern =
    /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@[A-Za-z-]+|--[A-Za-z0-9-]+|[A-Za-z-]+(?=\s*:)|#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|ms|s|deg|fr)?\b/g;
  let cursor = 0;
  for (const match of code.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) pushToken(out, "plain", code.slice(cursor, index));
    const text = match[0];
    let kind: SyntaxTokenKind = "plain";
    if (text.startsWith("/*")) kind = "comment";
    else if (text.startsWith('"') || text.startsWith("'")) kind = "string";
    else if (text.startsWith("@")) kind = "keyword";
    else if (text.startsWith("--")) kind = "attr";
    else if (text.startsWith("#") || /^\d/u.test(text)) kind = "number";
    else kind = "prop";
    pushToken(out, kind, text);
    cursor = index + text.length;
  }
  if (cursor < code.length) pushToken(out, "plain", code.slice(cursor));
  return out;
}

function tokenizeCodeFamily(
  code: string,
  family: Exclude<LangFamily, "json" | "yaml" | "html" | "css" | "diff" | "plain">,
): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  const keywords = KEYWORDS[family];
  const hashComment = family === "py" || family === "bash";
  const sqlComment = family === "sql";
  const pattern = hashComment
    ? /#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\b0x[0-9a-fA-F_]+\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b/g
    : sqlComment
      ? /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:\\.|[^"\\])*"|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b/g
      : /\/\/[^\n]*|\/\*[\s\S]*?\*\/|`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b0[xXoObB][0-9a-fA-F_]+\b|\b\d+(?:_\d+)*(?:\.\d+)?(?:[eE][+-]?\d+)?n?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b/g;

  let cursor = 0;
  for (const match of code.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) pushToken(out, "plain", code.slice(cursor, index));
    const text = match[0];
    let kind: SyntaxTokenKind = "plain";
    if (
      text.startsWith("//") ||
      text.startsWith("/*") ||
      (hashComment && text.startsWith("#")) ||
      (sqlComment && text.startsWith("--"))
    ) {
      kind = "comment";
    } else if (text.startsWith('"') || text.startsWith("'") || text.startsWith("`")) {
      kind = "string";
    } else if (text.startsWith("$") && family === "bash") {
      kind = "attr";
    } else if (/^\d/u.test(text)) {
      kind = "number";
    } else {
      const lookup = family === "sql" ? text.toLowerCase() : text;
      if (keywords.has(lookup)) {
        kind = "keyword";
      } else if (/^[A-Z][A-Za-z0-9_]*$/u.test(text) && family !== "sql") {
        kind = "type";
      } else if (code[index + text.length] === "(") {
        kind = "func";
      }
    }
    pushToken(out, kind, text);
    cursor = index + text.length;
  }
  if (cursor < code.length) pushToken(out, "plain", code.slice(cursor));
  return out;
}

/** @experimental */
export function tokenizeCode(code: string, language?: string): readonly SyntaxToken[] {
  if (!code) return [];
  const family = resolveFamily(language);
  switch (family) {
    case "plain":
      return [{ kind: "plain", text: code }];
    case "diff":
      return tokenizeDiff(code);
    case "json":
      return tokenizeJson(code);
    case "yaml":
      return tokenizeYaml(code);
    case "html":
      return tokenizeHtml(code);
    case "css":
      return tokenizeCss(code);
    case "js":
    case "py":
    case "rust":
    case "go":
    case "bash":
    case "sql":
      return tokenizeCodeFamily(code, family);
  }
}

/** @experimental */
export function appendHighlightedCode(target: HTMLElement, code: string, language?: string): void {
  const tokens = tokenizeCode(code, language);
  for (const token of tokens) {
    if (token.kind === "plain") {
      target.append(document.createTextNode(token.text));
    } else {
      const span = document.createElement("span");
      span.className = `may-tok-${token.kind}`;
      span.textContent = token.text;
      target.append(span);
    }
  }
}

const DEFAULT_LAZY_HIGHLIGHT_THRESHOLD = 1500;
const pendingHighlights = new WeakMap<Element, () => void>();
let sharedHighlightObserver: IntersectionObserver | undefined;

function getHighlightObserver(): IntersectionObserver | undefined {
  if (typeof IntersectionObserver !== "function") return undefined;
  sharedHighlightObserver ??= new IntersectionObserver(
    (entries, observer) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const hydrate = pendingHighlights.get(entry.target);
        if (!hydrate) continue;
        pendingHighlights.delete(entry.target);
        observer.unobserve(entry.target);
        hydrate();
      }
    },
    { rootMargin: "300px 0px" },
  );
  return sharedHighlightObserver;
}

/**
 * Lazily syntax-highlights large code blocks when they approach the viewport via `IntersectionObserver`,
 * keeping plain text rendered immediately for layout, search, and copy, with graceful fallback when
 * `IntersectionObserver` is unavailable.
 * @experimental
 */
export function appendLazyHighlightedCode(
  target: HTMLElement,
  code: string,
  language?: string,
  options?: { readonly thresholdChars?: number },
): void {
  const threshold = options?.thresholdChars ?? DEFAULT_LAZY_HIGHLIGHT_THRESHOLD;
  const observer = code.length >= threshold ? getHighlightObserver() : undefined;
  if (!observer) {
    appendHighlightedCode(target, code, language);
    return;
  }
  target.textContent = code;
  target.dataset.highlightPending = "true";
  pendingHighlights.set(target, () => {
    target.replaceChildren();
    delete target.dataset.highlightPending;
    appendHighlightedCode(target, code, language);
  });
  observer.observe(target);
}

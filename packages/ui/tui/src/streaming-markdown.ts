import type { Component, RenderResult, RenderSize } from "./component.js";
import { renderMarkdownDocument, type MarkdownOptions } from "./markdown.js";
import { renderTextDocument, type TextDocumentLine } from "./text-selection.js";

/** @experimental */
export interface MarkdownTailHeal {
  readonly strip: number;
  readonly append: string;
}

/** @experimental */
export interface PendingMarkdownMarkerSplit {
  readonly visible: string;
  readonly held: string;
}

/** @experimental */
export interface StreamingMarkdownBlock {
  readonly raw: string;
  readonly status: "settled" | "streaming";
  readonly lines: readonly TextDocumentLine[];
}

/** @experimental */
export interface StreamingMarkdownOptions extends MarkdownOptions {
  readonly streaming?: boolean;
  readonly healInline?: boolean;
  readonly holdPendingMarkers?: boolean;
}

const RE_LINK_TAIL = /(!?)\[([^\]\n]*)\]\(([^)\n]*)$/u;
const RE_SETEXT_CANDIDATE = /^[ \t]*(?:-+|=+)[ \t]*$/u;
const RE_FENCE_OPEN = /^[ \t]{0,3}(`{3,}|~{3,})([^\n]*)$/u;

/**
 * Hold back an incomplete trailing block marker (`#`, `##`, `-`, `>`, ```` ``` ````, `---`, `===`, `1.`)
 * until content or a newline arrives, preventing transient flicker into Setext headings or horizontal rules.
 * @experimental
 */
export function splitPendingMarkdownMarker(text: string): PendingMarkdownMarkerSplit {
  const lastNewline = text.lastIndexOf("\n");
  const lineStart = lastNewline + 1;
  const tailLine = text.slice(lineStart);
  if (tailLine === "") return { visible: text, held: "" };

  if (RE_SETEXT_CANDIDATE.test(tailLine)) {
    return { visible: text.slice(0, lineStart), held: tailLine };
  }
  if (tailLine.length > 16) return { visible: text, held: "" };

  const trimmed = tailLine.trim();
  if (trimmed === "") return { visible: text, held: "" };

  const first = trimmed.charCodeAt(0);
  if (
    first === 0x23 /* # */ ||
    first === 0x60 /* ` */ ||
    first === 0x7e /* ~ */ ||
    first === 0x2d /* - */ ||
    first === 0x2a /* * */ ||
    first === 0x5f /* _ */ ||
    first === 0x3d /* = */
  ) {
    let allSame = true;
    for (let index = 1; index < trimmed.length; index++) {
      if (trimmed.charCodeAt(index) !== first) {
        allSame = false;
        break;
      }
    }
    if (allSame) {
      const maxHold = first === 0x23 ? 6 : first === 0x60 || first === 0x7e ? 3 : 3;
      if (trimmed.length <= maxHold) {
        return { visible: text.slice(0, lineStart), held: tailLine };
      }
    }
  }

  if (trimmed === "+" || trimmed === ">" || trimmed === "•") {
    return { visible: text.slice(0, lineStart), held: tailLine };
  }

  let digits = 0;
  while (digits < trimmed.length) {
    const code = trimmed.charCodeAt(digits);
    if (code < 0x30 || code > 0x39) break;
    digits += 1;
  }
  if (digits > 0) {
    const rest = trimmed.slice(digits);
    if (rest === "" || rest === "." || rest === ")") {
      return { visible: text.slice(0, lineStart), held: tailLine };
    }
  }

  return { visible: text, held: "" };
}

interface OpenDelimiter {
  readonly ch: number;
  len: number;
  readonly after: number;
  readonly start: number;
}

/**
 * Compute the tail edit needed to heal unclosed inline Markdown delimiters at the end of a streaming run.
 * @experimental
 */
export function computeMarkdownTailHeal(input: string): MarkdownTailHeal {
  const end = rtrimLength(input);
  let text = input.slice(0, end);
  if (text === "") return { strip: 0, append: "" };

  let heal: MarkdownTailHeal = { strip: 0, append: "" };
  const lastOpenBracket = text.lastIndexOf("[");
  if (lastOpenBracket >= 0 && (lastOpenBracket === 0 || text[lastOpenBracket - 1] !== "\\")) {
    const start = lastOpenBracket > 0 && text[lastOpenBracket - 1] === "!" ? lastOpenBracket - 1 : lastOpenBracket;
    const match = RE_LINK_TAIL.exec(text.slice(start));
    if (match !== null) {
      const matchLength = match[0].length;
      const replacement = match[1] === "!" ? "" : (match[2] ?? "");
      heal = { strip: matchLength, append: replacement };
      text = text.slice(0, text.length - matchLength) + replacement;
    }
  }

  const length = text.length;
  let codeOpen: { readonly len: number; readonly start: number } | undefined;
  let wordHadEm = false;
  const stack: OpenDelimiter[] = [];
  let stars = 0;
  let underscores = 0;
  let tildes = 0;

  const push = (open: OpenDelimiter): void => {
    if (open.ch === 0x2a) stars += 1;
    else if (open.ch === 0x5f) underscores += 1;
    else tildes += 1;
    stack.push(open);
  };
  const pop = (): void => {
    const popped = stack.pop();
    if (popped === undefined) return;
    if (popped.ch === 0x2a) stars -= 1;
    else if (popped.ch === 0x5f) underscores -= 1;
    else tildes -= 1;
  };
  const hasOpen = (ch: number): boolean => (ch === 0x2a ? stars : ch === 0x5f ? underscores : tildes) > 0;

  let index = 0;
  while (index < length) {
    const code = text.charCodeAt(index);
    if (codeOpen !== undefined) {
      if (code === 0x60) {
        let run = 1;
        while (index + run < length && text.charCodeAt(index + run) === 0x60) run += 1;
        if (run === codeOpen.len) codeOpen = undefined;
        index += run;
      } else {
        index += 1;
      }
      continue;
    }
    if (isSpace(code)) {
      wordHadEm = false;
      index += 1;
      continue;
    }
    if (code === 0x5c /* \ */) {
      index += 2;
      continue;
    }
    if (code === 0x60 /* ` */) {
      let run = 1;
      while (index + run < length && text.charCodeAt(index + run) === 0x60) run += 1;
      codeOpen = { len: run, start: index };
      index += run;
      continue;
    }
    if (code === 0x2a /* * */ || code === 0x5f /* _ */ || code === 0x7e /* ~ */) {
      let run = 1;
      while (index + run < length && text.charCodeAt(index + run) === code) run += 1;
      const prev = index > 0 ? text.charCodeAt(index - 1) : Number.NaN;
      const next = index + run < length ? text.charCodeAt(index + run) : Number.NaN;
      const atEnd = index + run === length;
      const isUnderscore = code === 0x5f;
      const isSingleStar = code === 0x2a && run === 1;
      const canOpen =
        (!isSpace(next) || atEnd) && !(isUnderscore && isAlnum(prev)) && !(isSingleStar && isAlnum(prev) && !wordHadEm);
      const canClose = !isSpace(prev) && !(isUnderscore && isAlnum(next));
      if (code === 0x2a && (run >= 2 || canOpen)) wordHadEm = true;
      if (code === 0x7e && run > 2) {
        index += run;
        continue;
      }
      let remaining = run;
      if (canClose) {
        while (remaining > 0 && stack.length > 0) {
          const current = stack.at(-1);
          if (current === undefined) break;
          if (current.ch !== code) {
            if (!hasOpen(code)) break;
            while (stack.length > 0 && stack.at(-1)?.ch !== code) pop();
          }
          const top = stack.at(-1);
          if (top === undefined) break;
          if (top.len <= remaining) {
            remaining -= top.len;
            pop();
          } else {
            top.len -= remaining;
            remaining = 0;
          }
        }
      }
      if (remaining > 0 && canOpen) {
        if (code === 0x7e) {
          push({ ch: code, len: remaining, after: index + run, start: index + (run - remaining) });
        } else if (remaining >= 3) {
          push({ ch: code, len: 2, after: index + run, start: index + (run - remaining) });
          push({ ch: code, len: 1, after: index + run, start: index + (run - remaining) + 2 });
        } else {
          push({ ch: code, len: remaining, after: index + run, start: index + (run - remaining) });
        }
      }
      index += run;
      continue;
    }
    index += 1;
  }

  let strip = 0;
  let append = "";
  let codeClosed = false;
  let nonSpaceEnd = rtrimLength(text);

  if (codeOpen !== undefined) {
    if (codeOpen.start + codeOpen.len >= nonSpaceEnd) {
      strip = length - codeOpen.start;
    } else {
      append += "`".repeat(codeOpen.len);
      codeClosed = true;
    }
  }

  let limit = length - strip;
  if (nonSpaceEnd > limit) {
    nonSpaceEnd = limit;
    while (nonSpaceEnd > 0 && isSpace(text.charCodeAt(nonSpaceEnd - 1))) nonSpaceEnd -= 1;
  }
  for (let s = stack.length - 1; s >= 0; s--) {
    const open = stack[s];
    if (open === undefined || open.start >= limit) continue;
    if (open.after >= nonSpaceEnd) {
      if (append === "") {
        let cut = open.start;
        while (cut > 0 && (text.charCodeAt(cut - 1) === 0x20 || text.charCodeAt(cut - 1) === 0x09)) cut -= 1;
        strip = length - cut;
        limit = cut;
        if (nonSpaceEnd > limit) {
          nonSpaceEnd = limit;
          while (nonSpaceEnd > 0 && isSpace(text.charCodeAt(nonSpaceEnd - 1))) nonSpaceEnd -= 1;
        }
      }
      continue;
    }
    append += String.fromCharCode(open.ch).repeat(open.len);
  }

  if (append !== "" && !codeClosed) {
    let cut = length - strip;
    while (cut > 0 && isSpace(text.charCodeAt(cut - 1))) cut -= 1;
    strip = length - cut;
  }

  return composeHeal(heal, { strip, append });
}

/**
 * Heal incomplete inline Markdown formatting at the end of a streaming snippet.
 * @experimental
 */
export function healStreamingMarkdownInline(raw: string): string {
  if (raw === "") return raw;
  const heal = computeMarkdownTailHeal(raw);
  if (heal.strip === 0 && heal.append === "") return raw;
  const end = rtrimLength(raw);
  return raw.slice(0, Math.max(0, end - heal.strip)) + heal.append;
}

/**
 * Incremental streaming Markdown state that caches settled top-level blocks and only re-renders the active tail.
 * @experimental
 */
export class StreamingMarkdownStream {
  private source = "";
  private settledCache: Array<{ readonly raw: string; readonly lines: readonly TextDocumentLine[] }> = [];
  private activeBlock: StreamingMarkdownBlock | undefined;
  private held = "";
  private renderCount = 0;

  constructor(private readonly options: StreamingMarkdownOptions = {}) {}

  get text(): string {
    return this.source;
  }

  get heldMarker(): string {
    return this.held;
  }

  get settledCount(): number {
    return this.settledCache.length;
  }

  /** Number of individual block renders executed across updates (useful for caching verification). */
  get blockRenderCount(): number {
    return this.renderCount;
  }

  get blocks(): readonly StreamingMarkdownBlock[] {
    const settled: StreamingMarkdownBlock[] = this.settledCache.map((block) => ({
      raw: block.raw,
      status: "settled",
      lines: block.lines,
    }));
    return this.activeBlock === undefined ? settled : [...settled, this.activeBlock];
  }

  append(delta: string): readonly TextDocumentLine[] {
    return this.update(this.source + delta, true);
  }

  finalize(): readonly TextDocumentLine[] {
    return this.update(this.source, false);
  }

  reset(): void {
    this.source = "";
    this.settledCache = [];
    this.activeBlock = undefined;
    this.held = "";
  }

  update(nextSource: string, streaming = this.options.streaming ?? true): readonly TextDocumentLine[] {
    this.source = nextSource;
    const holdMarkers = streaming && (this.options.holdPendingMarkers ?? true);
    const healInline = streaming && (this.options.healInline ?? true);
    let visible = nextSource;
    this.held = "";
    if (holdMarkers) {
      const split = splitPendingMarkdownMarker(nextSource);
      visible = split.visible;
      this.held = split.held;
    }

    const segments = splitTopLevelBlocks(visible, streaming);
    const settledRaw = streaming ? segments.slice(0, -1) : segments;
    const tailRaw = streaming ? segments.at(-1) : undefined;

    let keep = 0;
    while (
      keep < this.settledCache.length &&
      keep < settledRaw.length &&
      this.settledCache[keep]?.raw === settledRaw[keep]
    ) {
      keep += 1;
    }
    this.settledCache.length = keep;
    for (let index = keep; index < settledRaw.length; index++) {
      const raw = settledRaw[index] ?? "";
      this.renderCount += 1;
      this.settledCache.push({ raw, lines: renderMarkdownDocument(raw, this.options) });
    }

    if (tailRaw !== undefined && tailRaw.trim() !== "") {
      const prepared = healInline ? healStreamingTailBlock(tailRaw) : tailRaw;
      this.renderCount += 1;
      this.activeBlock = {
        raw: tailRaw,
        status: "streaming",
        lines: renderMarkdownDocument(prepared, this.options),
      };
    } else {
      this.activeBlock = undefined;
    }

    return this.documentLines();
  }

  documentLines(): readonly TextDocumentLine[] {
    const blocks = this.blocks.filter((block) => block.lines.some((line) => line.value !== ""));
    if (blocks.length === 0) return [{ value: "", copy: { start: 0, end: 0 } }];
    const output: TextDocumentLine[] = [];
    for (const [index, block] of blocks.entries()) {
      if (index > 0) output.push({ value: "", copy: { start: 0, end: 0 } });
      output.push(...block.lines);
    }
    return output;
  }
}

/**
 * Retained terminal component for streaming Markdown with tail-healing and settled-block caching.
 * @experimental
 */
export class StreamingMarkdown implements Component {
  private readonly stream: StreamingMarkdownStream;

  constructor(
    private readonly value: string | (() => string),
    private readonly options: StreamingMarkdownOptions = {},
  ) {
    this.stream = new StreamingMarkdownStream(options);
  }

  render(size: RenderSize): RenderResult {
    const source = typeof this.value === "function" ? this.value() : this.value;
    const document = this.stream.update(source, this.options.streaming ?? true);
    return renderTextDocument(document, size, this.options);
  }
}

function healStreamingTailBlock(block: string): string {
  const openFence = findOpenFence(block);
  if (openFence !== undefined) {
    const newline = block.endsWith("\n") ? "" : "\n";
    return `${block}${newline}${openFence}`;
  }
  return healStreamingMarkdownInline(block);
}

function findOpenFence(block: string): string | undefined {
  let fenceChar = "";
  let fenceLength = 0;
  for (const line of block.split("\n")) {
    if (fenceChar === "") {
      const match = RE_FENCE_OPEN.exec(line);
      if (match !== null) {
        const marker = match[1] ?? "";
        const info = match[2] ?? "";
        if (!(marker.startsWith("`") && info.includes("`"))) {
          fenceChar = marker[0] ?? "";
          fenceLength = marker.length;
        }
      }
      continue;
    }
    const trimmed = line.trim();
    if (trimmed.length >= fenceLength && trimmed[0] === fenceChar && [...trimmed].every((ch) => ch === fenceChar)) {
      fenceChar = "";
      fenceLength = 0;
    }
  }
  return fenceChar === "" ? undefined : fenceChar.repeat(fenceLength);
}

function splitTopLevelBlocks(source: string, streaming: boolean): string[] {
  if (source.trim() === "") return [];
  const lines = source.split("\n");
  const blocks: string[] = [];
  let current: string[] = [];
  let fenceChar = "";
  let fenceLength = 0;

  const flush = (): void => {
    if (current.length === 0) return;
    const raw = current.join("\n").trimEnd();
    if (raw.trim() !== "") blocks.push(raw);
    current = [];
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (fenceChar !== "") {
      current.push(line);
      const trimmed = line.trim();
      if (trimmed.length >= fenceLength && trimmed[0] === fenceChar && [...trimmed].every((ch) => ch === fenceChar)) {
        fenceChar = "";
        fenceLength = 0;
      }
      continue;
    }

    const fenceMatch = RE_FENCE_OPEN.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1] ?? "";
      const info = fenceMatch[2] ?? "";
      if (!(marker.startsWith("`") && info.includes("`"))) {
        if (current.length > 0 && current.some((entry) => entry.trim() !== "")) flush();
        fenceChar = marker[0] ?? "";
        fenceLength = marker.length;
        current.push(line);
        continue;
      }
    }

    if (line.trim() === "") {
      if (current.length > 0) flush();
      continue;
    }

    current.push(line);
  }

  if (current.length > 0) {
    const raw = current.join("\n");
    if (raw.trim() !== "") blocks.push(streaming ? raw : raw.trimEnd());
  }
  return blocks;
}

function isSpace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || Number.isNaN(code);
}

function isAlnum(code: number): boolean {
  return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function rtrimLength(text: string): number {
  let end = text.length;
  while (end > 0 && isSpace(text.charCodeAt(end - 1))) end -= 1;
  return end;
}

function composeHeal(first: MarkdownTailHeal, second: MarkdownTailHeal): MarkdownTailHeal {
  if (second.strip <= first.append.length) {
    return {
      strip: first.strip,
      append: first.append.slice(0, first.append.length - second.strip) + second.append,
    };
  }
  return {
    strip: first.strip + (second.strip - first.append.length),
    append: second.append,
  };
}

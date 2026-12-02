import { normalizeValue } from "./editor-history.js";

/** @experimental */
export const DEFAULT_PASTE_FOLD_LINES = 3;

/** @experimental */
export const DEFAULT_PASTE_FOLD_CHARS = 150;

/** @experimental */
export interface PasteFoldOptions {
  readonly enabled?: boolean;
  readonly minLines?: number;
  readonly minCharacters?: number;
}

/** @experimental */
export interface PasteFoldChip {
  readonly token: string;
  readonly label: string;
  readonly content: string;
  readonly lineCount: number;
}

const PRIVATE_USE_START = 0xe000;
const PRIVATE_USE_LIMIT = 0xf8ff;

/**
 * Determine whether a pasted string should be folded into an atomic editor chip.
 * @experimental
 */
export function shouldFoldPaste(value: string, options: PasteFoldOptions = {}): boolean {
  if (options.enabled === false) return false;
  const normalized = normalizeValue(value);
  if (normalized === "") return false;
  const minLines = options.minLines ?? DEFAULT_PASTE_FOLD_LINES;
  const minCharacters = options.minCharacters ?? DEFAULT_PASTE_FOLD_CHARS;
  const lineCount = normalized.split("\n").length;
  return lineCount >= minLines || normalized.length > minCharacters;
}

/**
 * Format the compact inline chip label for a folded paste payload.
 * @experimental
 */
export function formatPasteFoldLabel(value: string): string {
  const normalized = normalizeValue(value);
  const lineCount = Math.max(1, normalized.split("\n").length);
  return `[Pasted ~${lineCount} ${lineCount === 1 ? "line" : "lines"}]`;
}

/**
 * Manages atomic folded paste chips inside `Editor`'s grapheme buffer, including
 * re-paste expansion when identical text is pasted adjacent to an existing chip.
 * @experimental
 */
export class PasteFoldManager {
  private readonly chips = new Map<string, PasteFoldChip>();
  private nextCode = PRIVATE_USE_START;
  private readonly enabled: boolean;
  private readonly minLines: number;
  private readonly minCharacters: number;

  constructor(options: boolean | PasteFoldOptions = true) {
    if (typeof options === "boolean") {
      this.enabled = options;
      this.minLines = DEFAULT_PASTE_FOLD_LINES;
      this.minCharacters = DEFAULT_PASTE_FOLD_CHARS;
    } else {
      this.enabled = options.enabled ?? true;
      this.minLines = options.minLines ?? DEFAULT_PASTE_FOLD_LINES;
      this.minCharacters = options.minCharacters ?? DEFAULT_PASTE_FOLD_CHARS;
    }
  }

  get activeChips(): readonly PasteFoldChip[] {
    return [...this.chips.values()];
  }

  isChipToken(grapheme: string): boolean {
    return this.chips.has(grapheme);
  }

  getChip(grapheme: string): PasteFoldChip | undefined {
    return this.chips.get(grapheme);
  }

  displayGrapheme(grapheme: string): string | undefined {
    return this.chips.get(grapheme)?.label;
  }

  expandGraphemes(graphemes: readonly string[]): string {
    if (this.chips.size === 0) return graphemes.join("");
    return graphemes.map((grapheme) => this.chips.get(grapheme)?.content ?? grapheme).join("");
  }

  /**
   * Handle a bracketed or clipboard paste against the editor's grapheme buffer.
   * Returns `expanded` if an adjacent chip with identical content was expanded inline,
   * `folded` if the paste collapsed into a new atomic chip, or `plain` otherwise.
   */
  resolvePaste(
    graphemes: readonly string[],
    cursorIndex: number,
    hasSelection: boolean,
    rawText: string,
  ):
    | { readonly kind: "expanded"; readonly replaceIndex: number; readonly text: string }
    | { readonly kind: "folded"; readonly chip: PasteFoldChip }
    | { readonly kind: "plain"; readonly text: string } {
    const normalized = normalizeValue(rawText);
    if (!this.enabled) return { kind: "plain", text: normalized };

    if (!hasSelection) {
      const before = cursorIndex > 0 ? graphemes[cursorIndex - 1] : undefined;
      if (before !== undefined && this.chips.get(before)?.content === normalized) {
        this.chips.delete(before);
        return { kind: "expanded", replaceIndex: cursorIndex - 1, text: normalized };
      }
      const after = cursorIndex < graphemes.length ? graphemes[cursorIndex] : undefined;
      if (after !== undefined && this.chips.get(after)?.content === normalized) {
        this.chips.delete(after);
        return { kind: "expanded", replaceIndex: cursorIndex, text: normalized };
      }
    }

    if (
      shouldFoldPaste(normalized, {
        enabled: this.enabled,
        minLines: this.minLines,
        minCharacters: this.minCharacters,
      })
    ) {
      const chip = this.allocateChip(normalized);
      if (chip !== undefined) return { kind: "folded", chip };
    }
    return { kind: "plain", text: normalized };
  }

  prune(graphemes: readonly string[]): void {
    if (this.chips.size === 0) return;
    const present = new Set(graphemes);
    for (const token of this.chips.keys()) {
      if (!present.has(token)) this.chips.delete(token);
    }
  }

  clear(): void {
    this.chips.clear();
    this.nextCode = PRIVATE_USE_START;
  }

  private allocateChip(content: string): PasteFoldChip | undefined {
    const start = this.nextCode;
    while (true) {
      const token = String.fromCharCode(this.nextCode);
      this.nextCode = this.nextCode >= PRIVATE_USE_LIMIT ? PRIVATE_USE_START : this.nextCode + 1;
      if (!this.chips.has(token)) {
        const chip: PasteFoldChip = {
          token,
          label: formatPasteFoldLabel(content),
          content,
          lineCount: Math.max(1, content.split("\n").length),
        };
        this.chips.set(token, chip);
        return chip;
      }
      if (this.nextCode === start) return undefined;
    }
  }
}

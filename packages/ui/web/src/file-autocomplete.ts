import { button, element, icon } from "./dom.js";

/** @experimental */
export interface WebUiFileSuggestion {
  readonly path: string;
  readonly label?: string;
  readonly kind?: "file" | "dir";
}

/** @experimental */
export type WebUiFileSuggestionProvider = (
  query: string,
) => Promise<readonly WebUiFileSuggestion[]> | readonly WebUiFileSuggestion[];

export interface FileMentionMatch {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

/**
 * Extracts an active `@path` mention immediately before the cursor position.
 * Ignores email-like tokens where `@` is preceded by a non-whitespace word character.
 * @experimental
 */
export function extractFileMentionQuery(value: string, caret: number): FileMentionMatch | null {
  const safeCaret = Math.max(0, Math.min(caret, value.length));
  const before = value.slice(0, safeCaret);
  const match = /(?:^|\s)@([^\s@"']*)$/u.exec(before);
  if (!match || match.index === undefined) return null;
  const full = match[0];
  const leadingSpace = full.startsWith("@") ? 0 : 1;
  const start = match.index + leadingSpace;
  return {
    start,
    end: safeCaret,
    query: match[1] ?? "",
  };
}

function formatMentionInsertion(filePath: string): string {
  return /\s/u.test(filePath) ? `@"${filePath}" ` : `@${filePath} `;
}

/**
 * Keyboard-navigable `@` file-mention autocomplete controller for the composer textarea.
 * @experimental
 */
export function createFileAutocomplete(
  textarea: HTMLTextAreaElement,
  provider?: WebUiFileSuggestionProvider,
): { readonly popup: HTMLElement; dispose(): void } {
  const popup = element("div", "file-suggestions");
  popup.hidden = true;
  popup.id = `file-suggestions-${Math.random().toString(36).slice(2, 8)}`;
  popup.setAttribute("role", "listbox");
  popup.setAttribute("aria-label", "文件引用补全");

  if (!provider) {
    return { popup, dispose: () => popup.remove() };
  }

  let items: readonly WebUiFileSuggestion[] = [];
  let activeIndex = 0;
  let activeMatch: FileMentionMatch | null = null;
  let requestSeq = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const clear = () => {
    requestSeq += 1;
    items = [];
    activeIndex = 0;
    activeMatch = null;
    popup.replaceChildren();
    popup.hidden = true;
  };

  const applySelection = (item: WebUiFileSuggestion) => {
    const match = activeMatch;
    if (!match) return;
    const insertion = formatMentionInsertion(item.path);
    const nextValue = textarea.value.slice(0, match.start) + insertion + textarea.value.slice(match.end);
    const nextCaret = match.start + insertion.length;
    textarea.value = nextValue;
    textarea.setSelectionRange(nextCaret, nextCaret);
    clear();
    textarea.dispatchEvent(new Event("input"));
    textarea.focus();
  };

  const render = () => {
    popup.replaceChildren();
    if (items.length === 0) {
      popup.hidden = true;
      return;
    }
    popup.hidden = false;
    items.forEach((item, index) => {
      const row = button("", () => applySelection(item), "file-suggestion-item");
      row.id = `${popup.id}-opt-${index}`;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(index === activeIndex));
      row.append(
        icon(item.kind === "dir" ? "worktree" : "file"),
        element("span", "file-suggestion-path", item.label ?? item.path),
      );
      if (item.label && item.label !== item.path) {
        row.append(element("span", "file-suggestion-sub", item.path));
      }
      popup.append(row);
    });
  };

  const scheduleLookup = () => {
    if (debounceTimer !== undefined) clearTimeout(debounceTimer);
    const caret = textarea.selectionStart ?? textarea.value.length;
    const match = extractFileMentionQuery(textarea.value, caret);
    if (!match) {
      clear();
      return;
    }
    activeMatch = match;
    const seq = ++requestSeq;
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      Promise.resolve(provider(match.query))
        .then((suggestions) => {
          if (disposed || seq !== requestSeq) return;
          items = suggestions.slice(0, 12);
          activeIndex = 0;
          render();
        })
        .catch(() => {
          if (!disposed && seq === requestSeq) clear();
        });
    }, 80);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (popup.hidden || items.length === 0 || event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      clear();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopImmediatePropagation();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      activeIndex = (activeIndex + delta + items.length) % items.length;
      render();
      return;
    }
    if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
      const selected = items[activeIndex];
      if (!selected) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      applySelection(selected);
    }
  };

  const onBlur = (event: FocusEvent) => {
    const related = event.relatedTarget;
    if (related instanceof Node && popup.contains(related)) return;
    clear();
  };

  textarea.addEventListener("input", scheduleLookup);
  textarea.addEventListener("click", scheduleLookup);
  textarea.addEventListener("keydown", onKeyDown, true);
  textarea.addEventListener("blur", onBlur);

  return {
    popup,
    dispose() {
      disposed = true;
      if (debounceTimer !== undefined) clearTimeout(debounceTimer);
      clear();
      textarea.removeEventListener("input", scheduleLookup);
      textarea.removeEventListener("click", scheduleLookup);
      textarea.removeEventListener("keydown", onKeyDown, true);
      textarea.removeEventListener("blur", onBlur);
      popup.remove();
    },
  };
}

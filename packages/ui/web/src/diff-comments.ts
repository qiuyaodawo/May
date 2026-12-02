import { button, element, icon } from "./dom.js";

/** @experimental */
export interface DiffLineComment {
  readonly id: string;
  readonly filePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly side: "old" | "new";
  readonly excerpt: string;
  readonly comment: string;
}

/** @experimental */
export interface DiffCommentStore {
  list(): readonly DiffLineComment[];
  hasComments(): boolean;
  add(input: Omit<DiffLineComment, "id">): DiffLineComment;
  remove(id: string): void;
  clear(): void;
  captureSubmission(): { readonly text: string; readonly commit: () => void } | null;
  subscribe(listener: () => void): () => void;
}

/** @experimental */
export function formatDiffCommentLocation(
  comment: Pick<DiffLineComment, "filePath" | "startLine" | "endLine" | "side">,
): string {
  const lineRange =
    comment.startLine === comment.endLine
      ? `L${comment.startLine}`
      : `L${Math.min(comment.startLine, comment.endLine)}-L${Math.max(comment.startLine, comment.endLine)}`;
  const sideTag = comment.side === "old" ? " (old)" : "";
  return `${comment.filePath}:${lineRange}${sideTag}`;
}

/** @experimental */
export function formatDiffCommentsForPrompt(comments: readonly DiffLineComment[]): string {
  if (comments.length === 0) return "";
  return comments
    .map((item) => {
      const location = formatDiffCommentLocation(item);
      const excerpt = item.excerpt.trim();
      const body = item.comment.trim();
      const lines = [`Review comment on \`${location}\`:`];
      if (excerpt) {
        lines.push("```", excerpt, "```");
      }
      if (body) lines.push(body);
      return lines.join("\n");
    })
    .join("\n\n");
}

/** @experimental */
export function createDiffCommentStore(): DiffCommentStore {
  let items: DiffLineComment[] = [];
  let seq = 0;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };

  return {
    list: () => items,
    hasComments: () => items.length > 0,
    add(input) {
      const created: DiffLineComment = {
        ...input,
        id: `review-${++seq}`,
      };
      items = [...items, created];
      notify();
      return created;
    },
    remove(id) {
      const next = items.filter((item) => item.id !== id);
      if (next.length === items.length) return;
      items = next;
      notify();
    },
    clear() {
      if (items.length === 0) return;
      items = [];
      notify();
    },
    captureSubmission() {
      if (items.length === 0) return null;
      const capturedIds = new Set(items.map((item) => item.id));
      const text = formatDiffCommentsForPrompt(items);
      return {
        text,
        commit: () => {
          const next = items.filter((item) => !capturedIds.has(item.id));
          if (next.length === items.length) return;
          items = next;
          notify();
        },
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** @experimental */
export interface QuoteCommentEditorOptions {
  readonly filePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly side: "old" | "new";
  readonly excerpt: string;
  readonly canSendNow: boolean;
  readonly onAddToPrompt: (comment: Omit<DiffLineComment, "id">) => void;
  readonly onSendNow: (comment: Omit<DiffLineComment, "id">) => void;
  readonly onCancel: () => void;
}

/**
 * Inline PR-style diff comment composer anchored beneath a selected diff line or range.
 * @experimental
 */
export function createQuoteCommentEditor(options: QuoteCommentEditorOptions): HTMLElement {
  const root = element("div", "diff-comment-editor");
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", `对 ${formatDiffCommentLocation(options)} 添加审阅意见`);

  const header = element("div", "diff-comment-editor-header");
  header.append(
    element("span", "diff-comment-location", formatDiffCommentLocation(options)),
    button("取消", options.onCancel, "text-button"),
  );

  const excerpt = element("pre", "diff-comment-excerpt", options.excerpt.slice(0, 600));

  const textarea = element("textarea", "diff-comment-textarea");
  textarea.rows = 3;
  textarea.maxLength = 4096;
  textarea.placeholder = "输入代码审阅意见…";
  textarea.setAttribute("aria-label", "代码审阅意见");

  const actions = element("div", "diff-comment-actions");
  const buildDraft = (): Omit<DiffLineComment, "id"> | null => {
    const comment = textarea.value.trim();
    if (!comment) return null;
    return {
      filePath: options.filePath,
      startLine: options.startLine,
      endLine: options.endLine,
      side: options.side,
      excerpt: options.excerpt,
      comment,
    };
  };

  const addBtn = button(
    "添加到输入框",
    () => {
      const draft = buildDraft();
      if (!draft) return;
      options.onAddToPrompt(draft);
    },
    "button",
  );
  addBtn.disabled = true;

  const sendBtn = button(
    "立即发送",
    () => {
      const draft = buildDraft();
      if (!draft) return;
      options.onSendNow(draft);
    },
    "button primary",
  );
  sendBtn.disabled = true;

  const syncButtons = () => {
    const hasText = textarea.value.trim().length > 0;
    addBtn.disabled = !hasText;
    sendBtn.disabled = !hasText || !options.canSendNow;
  };
  textarea.addEventListener("input", syncButtons);
  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      options.onCancel();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      const draft = buildDraft();
      if (!draft) return;
      if (options.canSendNow) options.onSendNow(draft);
      else options.onAddToPrompt(draft);
    }
  });

  actions.append(addBtn, sendBtn);
  root.append(header, excerpt, textarea, actions);
  queueMicrotask(() => textarea.focus());
  return root;
}

export function createReviewCommentChipBar(
  store: DiffCommentStore,
  onJump: (comment: DiffLineComment) => void,
): { readonly root: HTMLElement; dispose(): void } {
  const root = element("div", "review-chip-bar");
  root.hidden = true;
  root.setAttribute("aria-label", "待发送的代码审阅意见");

  const render = () => {
    const items = store.list();
    root.replaceChildren();
    root.hidden = items.length === 0;
    for (const item of items) {
      const chip = element("div", "review-chip");
      const jump = element("button", "review-chip-jump");
      jump.type = "button";
      jump.title = `${formatDiffCommentLocation(item)}\n${item.comment}`;
      jump.append(
        icon("comment"),
        element("span", "review-chip-loc", formatDiffCommentLocation(item)),
        element("span", "review-chip-text", item.comment.length > 36 ? `${item.comment.slice(0, 36)}…` : item.comment),
      );
      jump.addEventListener("click", () => onJump(item));

      const remove = element("button", "review-chip-remove");
      remove.type = "button";
      remove.setAttribute("aria-label", `移除审阅意见 ${formatDiffCommentLocation(item)}`);
      remove.append(icon("close"));
      remove.addEventListener("click", () => store.remove(item.id));

      chip.append(jump, remove);
      root.append(chip);
    }
  };

  const unsubscribe = store.subscribe(render);
  render();
  return {
    root,
    dispose: unsubscribe,
  };
}

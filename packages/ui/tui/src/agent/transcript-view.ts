import { Keymap, mergeKeyBindings, type KeyBindingDefinition, type KeyStroke } from "../keybindings/index.js";
import type { FocusTarget, InteractiveComponent, RenderResult, RenderSize, PointerEvent } from "../component.js";
import { Markdown } from "../markdown.js";
import { placeImages, type ImagePlacement } from "../component.js";
import type { TerminalImages } from "../images.js";
import type { ScrollRegion } from "../scroll-view.js";
import { sanitizeTerminalText, Text } from "../text.js";
import { DEFAULT_DARK_THEME, resolveSyntaxTheme, type TuiTheme } from "../theme.js";
import { renderTextDocument, type TextRow } from "../text-selection.js";
import type { TranscriptItem, TranscriptStore } from "./transcript-store.js";
import { createCodingToolRendererRegistry, type ToolRendererRegistry } from "./tool-renderers.js";
import {
  expandTranscriptDisplayEntries,
  groupTranscriptItems,
  renderExplorationGroupDocument,
  type TranscriptDisplayEntry,
} from "./transcript-grouping.js";
import { TranscriptItemView } from "./transcript-item-view.js";
import { TranscriptSelectionController } from "./transcript-selection.js";

/** @experimental */
export interface TranscriptViewOptions {
  readonly keybindings?: readonly KeyBindingDefinition[];
  readonly images?: TerminalImages;
  readonly showReasoning?: boolean;
  readonly showToolDetails?: boolean;
  readonly streamingMarkdown?: boolean;
  readonly groupExplorationTools?: boolean;
  readonly explorationTools?: ReadonlySet<string>;
  readonly selected?: boolean;
  readonly maximumToolOutputCharacters?: number;
  readonly theme?: TuiTheme;
  readonly toolRenderers?: ToolRendererRegistry;
  /** Label shown above assistant messages. Defaults to "May". */
  readonly assistantLabel?: string;
  /** Label shown above user messages. Defaults to "You". */
  readonly userLabel?: string;
  readonly emptyMessage?: string;
  readonly selectedToolDetailsHint?: string;
  readonly toolDetailsHint?: string;
}

/** @experimental */
export const TRANSCRIPT_KEYBINDINGS: readonly KeyBindingDefinition[] = [
  { context: "transcript", keys: "j", action: "tool.next" },
  { context: "transcript", keys: "k", action: "tool.previous" },
  { context: "transcript", keys: "enter", action: "tool.toggle" },
  { context: "transcript", keys: "space", action: "tool.toggle" },
];

interface CachedEntryRender {
  readonly key: string;
  readonly lines: readonly string[];
  readonly images?: readonly ImagePlacement[];
  readonly replyStart?: number;
  readonly textRows?: readonly (TextRow | undefined)[];
}

/** @experimental */
export class TranscriptView implements InteractiveComponent, FocusTarget {
  private readonly keymap: Keymap;
  private readonly selection = new TranscriptSelectionController();
  private reasoningVisible: boolean;
  private toolDetailsVisible: boolean;
  private readonly groupExploration: boolean;
  private focused = false;
  private selectedToolId: string | undefined;
  private readonly toolDetailOverrides = new Map<string, boolean>();
  private readonly groupExpandedOverrides = new Map<string, boolean>();
  private readonly toolAnchors = new Map<string, ScrollRegion>();
  private revealedReplyId: string | undefined;
  private replyAnchor: ScrollRegion | undefined;
  private theme: TuiTheme;
  private themeRevision = 0;
  private readonly toolRenderers: ToolRendererRegistry;
  private tailCache = new WeakMap<TranscriptItem, CachedEntryRender>();

  constructor(
    private readonly store: TranscriptStore,
    private readonly options: TranscriptViewOptions = {},
  ) {
    this.keymap = new Keymap(mergeKeyBindings(TRANSCRIPT_KEYBINDINGS, options.keybindings), {
      actions: TRANSCRIPT_KEYBINDINGS.map((binding) => binding.action),
    });
    this.reasoningVisible = options.showReasoning ?? true;
    this.toolDetailsVisible = options.showToolDetails ?? false;
    this.groupExploration = options.groupExplorationTools ?? true;
    this.theme = options.theme ?? DEFAULT_DARK_THEME;
    this.toolRenderers = options.toolRenderers ?? createCodingToolRendererRegistry();
  }

  get showReasoning(): boolean {
    return this.reasoningVisible;
  }

  get hasSelection(): boolean {
    return this.selectedText !== "";
  }

  get selectedText(): string {
    return this.selection.selectedText(this.displayEntryIds());
  }

  setTheme(theme: TuiTheme): void {
    if (this.theme === theme) return;
    this.theme = theme;
    this.themeRevision += 1;
    this.tailCache = new WeakMap();
  }

  clearSelection(): void {
    this.selection.clear();
  }

  dispose(): void {
    this.selection.dispose();
    this.toolAnchors.clear();
    this.tailCache = new WeakMap();
  }

  handlePointer(event: PointerEvent): boolean {
    return this.selection.handlePointer(event);
  }

  get showToolDetails(): boolean {
    return this.toolDetailsVisible;
  }

  get toolDetailsMode(): "all" | "off" | "custom" {
    if (this.toolDetailOverrides.size > 0 || this.groupExpandedOverrides.size > 0) return "custom";
    return this.toolDetailsVisible ? "all" : "off";
  }

  get selectedToolAnchor(): ScrollRegion | undefined {
    return this.selectedToolId === undefined ? undefined : this.toolAnchors.get(this.selectedToolId);
  }

  /** 最近一次渲染中，当前最终回复正文的第一行。 */
  get latestReplyAnchor(): ScrollRegion | undefined {
    return this.revealedReplyId === this.store.latestReply?.id ? this.replyAnchor : undefined;
  }

  /** 保留最终回复的完整正文，使其开头可以通过滚动定位。 */
  revealLatestReply(): boolean {
    const reply = this.store.latestReply;
    if (reply === undefined) return false;
    this.revealedReplyId = reply.id;
    return true;
  }

  setFocused(focused: boolean): void {
    if (this.focused !== focused) this.keymap.reset();
    this.focused = focused;
    if (focused) this.ensureSelectedTool();
  }

  handleKey(stroke: KeyStroke): boolean {
    if (!this.focused) return false;
    const result = this.keymap.resolve(stroke, ["transcript"]);
    if (result.type !== "action") return result.type === "pending";
    if (result.action === "tool.next") return this.moveToolSelection(1);
    if (result.action === "tool.previous") return this.moveToolSelection(-1);
    return this.toggleSelectedTool();
  }

  toggleReasoning(): boolean {
    this.reasoningVisible = !this.reasoningVisible;
    return this.reasoningVisible;
  }

  toggleToolDetails(): boolean {
    this.toolDetailsVisible = !this.toolDetailsVisible;
    this.toolDetailOverrides.clear();
    this.groupExpandedOverrides.clear();
    return this.toolDetailsVisible;
  }

  toggleSelectedTool(): boolean {
    const entries = this.displayEntries();
    this.ensureSelectedTool(entries);
    const id = this.selectedToolId;
    if (id === undefined) return false;
    const group = entries.find((entry) => entry.kind === "exploration-group" && entry.id === id);
    if (group !== undefined && group.kind === "exploration-group") {
      const next = !this.isGroupExpanded(id);
      this.groupExpandedOverrides.set(id, next);
      if (next && group.items[0] !== undefined) this.selectedToolId = group.items[0].id;
      return true;
    }
    this.toolDetailOverrides.set(id, !this.isToolExpanded(id));
    return true;
  }

  render(size: RenderSize): RenderResult {
    const entries = this.displayEntries();
    return this.selection.highlight(this.renderItems(entries, size, false), entries.map(entryId));
  }

  /** ScrollView hook: retain the latest rows when the bounded buffer overflows. */
  renderTail(size: RenderSize): RenderResult {
    const entries = this.displayEntries();
    return this.selection.highlight(this.renderItems(entries, size, true), entries.map(entryId));
  }

  private displayEntries(): readonly TranscriptDisplayEntry[] {
    const grouped = groupTranscriptItems(this.store.items, {
      enabled: this.groupExploration,
      ...(this.options.explorationTools === undefined ? {} : { explorationTools: this.options.explorationTools }),
    });
    return expandTranscriptDisplayEntries(grouped, (id) => this.isGroupExpanded(id));
  }

  private displayEntryIds(): readonly string[] {
    return this.displayEntries().map(entryId);
  }

  private isGroupExpanded(groupId: string): boolean {
    return this.groupExpandedOverrides.get(groupId) ?? this.toolDetailsVisible;
  }

  private renderItems(entries: readonly TranscriptDisplayEntry[], size: RenderSize, retainTail: boolean): RenderResult {
    this.replyAnchor = undefined;
    if (this.store.items.length === 0) {
      return new Text(sanitizeTerminalText(this.options.emptyMessage ?? "No messages yet."), {
        style: this.theme.dim,
      }).render(size);
    }
    this.ensureSelectedTool(entries);
    this.toolAnchors.clear();
    const orderedIds = entries.map(entryId);
    if (retainTail) return this.renderTailItems(entries, orderedIds, size);
    const lines: string[] = [];
    const images: ImagePlacement[] = [];
    const textRows: Array<TextRow | undefined> = [];
    for (const entry of entries) {
      if (lines.length >= size.height) break;
      if (lines.length > 0) {
        lines.push("");
        textRows.push(undefined);
      }
      if (lines.length >= size.height) break;
      const start = lines.length;
      const id = entryId(entry);
      const result = this.renderEntry(entry, size.width, size.height - lines.length);
      lines.push(...result.lines.slice(0, size.height - lines.length));
      textRows.push(...result.lines.map((_, index) => result.textRows?.[index]));
      this.selection.rememberSources(id, result, orderedIds);
      images.push(...placeImages(result.images, start, size.height));
      if (isSelectableEntry(entry)) this.toolAnchors.set(id, { start, end: start });
    }
    return { lines, textRows, ...(images.length ? { images } : {}) };
  }

  private renderTailItems(
    entries: readonly TranscriptDisplayEntry[],
    orderedIds: readonly string[],
    size: RenderSize,
  ): RenderResult {
    const chunks: Array<{
      readonly entry: TranscriptDisplayEntry;
      readonly lines: readonly string[];
      readonly images?: readonly ImagePlacement[];
      readonly replyStart?: number;
      readonly textRows?: readonly (TextRow | undefined)[];
    }> = [];
    let remaining = size.height;
    const latestReply = this.store.latestReply;
    const revealedIndex =
      latestReply?.id === this.revealedReplyId
        ? entries.findIndex((entry) => entry.kind === "item" && entry.item.id === this.revealedReplyId)
        : -1;
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index]!;
      const separator = chunks.length === 0 ? 0 : 1;
      const available = remaining - separator;
      const revealReply = entry.kind === "item" && entry.item.kind === "assistant" && index === revealedIndex;
      const keepForReply = revealedIndex >= 0 && index >= revealedIndex;
      if (available <= 0 && !keepForReply) break;
      const id = entryId(entry);
      const cacheOwner = entry.kind === "item" ? entry.item : entry.items[0];
      const groupSignature =
        entry.kind === "exploration-group"
          ? `${entry.items.length}:${entry.items.map((item) => `${item.id}:${item.status}`).join(",")}`
          : "";
      const key = `${this.themeRevision}:${this.options.images?.revision}:${this.toolRenderers.revision}:${size.width}:${size.height}:${this.reasoningVisible}:${entry.kind === "item" && entry.item.kind === "tool" && this.isToolExpanded(id)}:${this.focused && id === this.selectedToolId}:${revealReply}:${groupSignature}`;
      let cached = cacheOwner === undefined ? undefined : this.tailCache.get(cacheOwner);
      if (cached?.key !== key) {
        const result = this.renderEntry(entry, size.width, Number.MAX_SAFE_INTEGER);
        this.selection.rememberSources(id, result, orderedIds);
        const lines = result.lines;
        const bodyLines =
          revealReply && entry.kind === "item" && entry.item.kind === "assistant"
            ? entry.item.content?.some((part) => part.type === "image")
              ? this.renderItem({ ...entry.item, reasoning: "" }, size.width, Number.MAX_SAFE_INTEGER).lines.length - 1
              : new Markdown(entry.item.text, {
                  theme: this.theme.markdown,
                  syntaxTheme: resolveSyntaxTheme(this.theme),
                }).render({
                  width: size.width,
                  height: Number.MAX_SAFE_INTEGER,
                }).lines.length
            : undefined;
        cached = {
          key,
          lines,
          ...(result.images ? { images: result.images } : {}),
          ...(result.textRows ? { textRows: result.textRows } : {}),
          ...(bodyLines === undefined ? {} : { replyStart: lines.length - bodyLines }),
        };
        if (cacheOwner !== undefined) this.tailCache.set(cacheOwner, cached);
      }
      const rendered = cached.lines;
      const replyStart = cached.replyStart;
      const cut =
        keepForReply && !revealReply
          ? 0
          : Math.max(0, Math.min(rendered.length - available, replyStart ?? rendered.length));
      const visible = rendered.slice(cut);
      chunks.unshift({
        entry,
        lines: visible,
        ...(cached.images ? { images: placeImages(cached.images, -cut, visible.length) } : {}),
        ...(cached.textRows ? { textRows: cached.textRows.slice(cut) } : {}),
        ...(replyStart === undefined ? {} : { replyStart: replyStart - cut }),
      });
      remaining -= visible.length + separator;
      if (visible.length < rendered.length && (revealedIndex < 0 || index <= revealedIndex)) break;
    }

    const lines: string[] = [];
    const images: ImagePlacement[] = [];
    const textRows: Array<TextRow | undefined> = [];
    for (const chunk of chunks) {
      if (lines.length > 0) {
        lines.push("");
        textRows.push(undefined);
      }
      const start = lines.length;
      lines.push(...chunk.lines);
      textRows.push(...chunk.lines.map((_, index) => chunk.textRows?.[index]));
      images.push(...placeImages(chunk.images, start, Number.MAX_SAFE_INTEGER));
      if (isSelectableEntry(chunk.entry)) {
        this.toolAnchors.set(entryId(chunk.entry), { start, end: start });
      }
      if (chunk.replyStart !== undefined) {
        this.replyAnchor = { start: start + chunk.replyStart, end: start + chunk.replyStart };
      }
    }
    return { lines, textRows, ...(images.length ? { images } : {}) };
  }

  private renderEntry(entry: TranscriptDisplayEntry, width: number, height: number): RenderResult {
    if (entry.kind === "exploration-group") {
      const selected = this.focused && entry.id === this.selectedToolId;
      const hint = selected
        ? (this.options.selectedToolDetailsHint ?? "Enter expand")
        : (this.options.toolDetailsHint ?? "Expand");
      const doc = renderExplorationGroupDocument(entry, { theme: this.theme, selected, hint });
      return renderTextDocument(doc, { width, height }, { sourceId: `${entry.id}:group` });
    }
    return this.renderItem(entry.item, width, height);
  }

  private renderItem(item: TranscriptItem, width: number, height: number): RenderResult {
    const selected = item.kind === "tool" && this.focused && item.id === this.selectedToolId;
    return new TranscriptItemView(item, {
      ...(this.options.images ? { images: this.options.images } : {}),
      showReasoning: this.reasoningVisible,
      showToolDetails: item.kind === "tool" ? this.isToolExpanded(item.id) : this.toolDetailsVisible,
      ...(this.options.streamingMarkdown === undefined ? {} : { streamingMarkdown: this.options.streamingMarkdown }),
      selected,
      maximumToolOutputCharacters: this.options.maximumToolOutputCharacters ?? 8_000,
      theme: this.theme,
      toolRenderers: this.toolRenderers,
      ...(this.options.assistantLabel === undefined ? {} : { assistantLabel: this.options.assistantLabel }),
      ...(this.options.userLabel === undefined ? {} : { userLabel: this.options.userLabel }),
      ...(this.options.selectedToolDetailsHint === undefined
        ? {}
        : { selectedToolDetailsHint: this.options.selectedToolDetailsHint }),
      ...(this.options.toolDetailsHint === undefined ? {} : { toolDetailsHint: this.options.toolDetailsHint }),
    }).render({ width, height });
  }

  private isToolExpanded(id: string): boolean {
    return this.toolDetailOverrides.get(id) ?? this.toolDetailsVisible;
  }

  private ensureSelectedTool(entries = this.displayEntries()): void {
    const selectable = entries.filter(isSelectableEntry).map(entryId);
    if (selectable.length === 0) {
      this.selectedToolId = undefined;
      return;
    }
    if (this.selectedToolId !== undefined && selectable.includes(this.selectedToolId)) return;
    this.selectedToolId = selectable.at(-1)!;
  }

  private moveToolSelection(direction: -1 | 1): boolean {
    const entries = this.displayEntries();
    const selectable = entries.filter(isSelectableEntry).map(entryId);
    if (selectable.length === 0) return false;
    this.ensureSelectedTool(entries);
    const current = this.selectedToolId === undefined ? -1 : selectable.indexOf(this.selectedToolId);
    const next = Math.min(selectable.length - 1, Math.max(0, current + direction));
    this.selectedToolId = selectable[next]!;
    return true;
  }
}

function entryId(entry: TranscriptDisplayEntry): string {
  return entry.kind === "exploration-group" ? entry.id : entry.item.id;
}

function isSelectableEntry(entry: TranscriptDisplayEntry): boolean {
  return entry.kind === "exploration-group" || entry.item.kind === "tool";
}

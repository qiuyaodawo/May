import { stripVTControlCharacters } from "node:util";
import { sanitizeTerminalText } from "../text.js";
import type { TextDocumentLine } from "../text-selection.js";
import { styleText, type TuiTheme } from "../theme.js";
import type { ToolTranscriptItem, TranscriptItem } from "./transcript-store.js";

/**
 * Default read-only exploration tools eligible for semantic grouping when consecutive and safe.
 * @experimental
 */
export const EXPLORATION_TOOL_NAMES: ReadonlySet<string> = new Set(["read", "glob", "grep", "fetch", "web_search"]);

const NEVER_FOLD_TOOL_NAMES: ReadonlySet<string> = new Set([
  "question",
  "ask_user",
  "ask",
  "user_input",
  "mcp_question",
]);

/** @experimental */
export interface ExplorationToolGroup {
  readonly kind: "exploration-group";
  readonly id: string;
  readonly items: readonly ToolTranscriptItem[];
}

/** @experimental */
export type TranscriptDisplayEntry = { readonly kind: "item"; readonly item: TranscriptItem } | ExplorationToolGroup;

/** @experimental */
export interface TranscriptGroupingOptions {
  readonly enabled?: boolean;
  readonly minGroupSize?: number;
  readonly explorationTools?: ReadonlySet<string>;
}

/**
 * Determine whether a single transcript item is a safe, read-only exploration tool call
 * that may be collapsed into an exploration summary group.
 *
 * Safety invariants:
 * - Never folds failed, denied, unknown, or not-started tools.
 * - Never folds interactive `question` calls.
 * - Never folds tools with a pending approval request.
 * @experimental
 */
export function isExplorationToolItem(
  item: TranscriptItem,
  options: {
    readonly explorationTools?: ReadonlySet<string>;
    readonly pendingApprovalTools?: ReadonlySet<string>;
  } = {},
): item is ToolTranscriptItem {
  if (item.kind !== "tool") return false;
  const toolName = item.call.name.trim().toLowerCase();
  if (NEVER_FOLD_TOOL_NAMES.has(toolName)) return false;
  const allowed = options.explorationTools ?? EXPLORATION_TOOL_NAMES;
  if (!allowed.has(toolName)) return false;
  if (item.status !== "completed" && item.status !== "running") return false;
  if (item.error !== undefined && item.error !== "") return false;
  if (item.status === "running" && options.pendingApprovalTools?.has(toolName) === true) return false;
  return true;
}

/**
 * Collapse consecutive safe exploration tool calls into expandable `ExplorationToolGroup` entries
 * while keeping pending approvals, failed/errored tools, and interactive questions visible.
 * @experimental
 */
export function groupTranscriptItems(
  items: readonly TranscriptItem[],
  options: TranscriptGroupingOptions = {},
): readonly TranscriptDisplayEntry[] {
  if (options.enabled === false) {
    return items.map((item) => ({ kind: "item", item }));
  }
  const minGroupSize = Math.max(2, options.minGroupSize ?? 2);
  const explorationTools = options.explorationTools ?? EXPLORATION_TOOL_NAMES;
  const pendingApprovalTools = new Set<string>();
  for (const item of items) {
    if (item.kind === "approval" && item.status === "pending") {
      pendingApprovalTools.add(item.toolName.trim().toLowerCase());
    }
  }

  const entries: TranscriptDisplayEntry[] = [];
  let buffer: ToolTranscriptItem[] = [];

  const flush = (): void => {
    if (buffer.length === 0) return;
    if (buffer.length >= minGroupSize) {
      const firstId = buffer[0]?.id ?? "group";
      entries.push({
        kind: "exploration-group",
        id: `exploration:${firstId}`,
        items: [...buffer],
      });
    } else {
      for (const tool of buffer) entries.push({ kind: "item", item: tool });
    }
    buffer = [];
  };

  for (const item of items) {
    if (isExplorationToolItem(item, { explorationTools, pendingApprovalTools })) {
      buffer.push(item);
      continue;
    }
    flush();
    entries.push({ kind: "item", item });
  }
  flush();
  return entries;
}

/**
 * Expand any exploration groups that are currently open into their constituent tool items.
 * @experimental
 */
export function expandTranscriptDisplayEntries(
  entries: readonly TranscriptDisplayEntry[],
  isGroupExpanded: (groupId: string) => boolean,
): readonly TranscriptDisplayEntry[] {
  const result: TranscriptDisplayEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === "exploration-group" && isGroupExpanded(entry.id)) {
      for (const item of entry.items) result.push({ kind: "item", item });
    } else {
      result.push(entry);
    }
  }
  return result;
}

/**
 * Format the compact summary label for an exploration tool group, e.g.
 * `Exploration (5 calls: read×3, grep×2)`.
 * @experimental
 */
export function formatExplorationGroupSummary(group: ExplorationToolGroup): string {
  const counts = new Map<string, number>();
  for (const item of group.items) {
    const name = sanitizeTerminalText(item.call.name);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const breakdown = [...counts.entries()].map(([name, count]) => `${name}×${count}`).join(", ");
  const total = group.items.length;
  return `Exploration (${total} ${total === 1 ? "call" : "calls"}: ${breakdown})`;
}

/**
 * Render a collapsed exploration group header line as a selectable text document.
 * @experimental
 */
export function renderExplorationGroupDocument(
  group: ExplorationToolGroup,
  options: {
    readonly theme: TuiTheme;
    readonly selected?: boolean;
    readonly hint?: string;
  },
): readonly TextDocumentLine[] {
  const running = group.items.some((item) => item.status === "running");
  const marker = running ? "●" : "✓";
  const markerStyle = running ? options.theme.toolPending : options.theme.toolSuccess;
  const selection = options.selected === true ? styleText("▸", options.theme.accent) : " ";
  const summary = formatExplorationGroupSummary(group);
  const hint = options.hint === undefined || options.hint === "" ? "" : ` · ${sanitizeTerminalText(options.hint)}`;
  const value =
    `${selection} ${styleText(marker, markerStyle)} ` +
    `${styleText(summary, options.theme.toolTitle)}` +
    `${hint === "" ? "" : styleText(hint, options.theme.muted)}`;
  const plainLength = stripVTControlCharacters(value).length;
  return [{ value, copy: { start: 4, end: Math.min(plainLength, 4 + summary.length) } }];
}

import type { UiBlock } from "@sortedyuan/ui-client";
import { element, icon } from "./dom.js";

/**
 * Read-only exploration tools eligible for consecutive grouping in transcript reading.
 * @experimental
 */
export const EXPLORATION_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read",
  "read_file",
  "readfile",
  "glob",
  "grep",
  "search",
  "find",
  "find_files",
  "list_dir",
  "list_files",
  "ls",
  "fetch",
  "web_fetch",
  "webfetch",
  "web_search",
  "websearch",
  "lsp_definition",
  "lsp_references",
  "lsp_hover",
  "lsp_symbols",
]);

const UNSAFE_TO_COLLAPSE_STATUSES: ReadonlySet<string> = new Set([
  "awaiting-approval",
  "failed",
  "denied",
  "unknown",
  "interrupted",
  "cancelled",
  "not-started",
]);

function normalizeToolName(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim().toLowerCase();
  const tail = trimmed.split(/[.:/]/u).at(-1) ?? trimmed;
  return tail;
}

/**
 * Returns true if a tool block is a safe read-only exploration call that may be folded
 * inside an exploration cluster. Pending approvals, errors, diagnostics, and non-read tools
 * NEVER return true.
 * @experimental
 */
export function isExplorationToolBlock(block: UiBlock, pendingApprovalBlockIds: ReadonlySet<string>): boolean {
  if (block.kind !== "tool") return false;
  if (pendingApprovalBlockIds.has(block.id)) return false;
  if (block.diagnostic !== undefined) return false;
  if (block.approval && (block.approval.status === "pending" || block.approval.status === "denied")) return false;
  if (block.status && UNSAFE_TO_COLLAPSE_STATUSES.has(block.status)) return false;
  const name = normalizeToolName(block.title);
  return EXPLORATION_TOOL_NAMES.has(name);
}

/** @experimental */
export type TranscriptRenderUnit =
  | { readonly kind: "single"; readonly block: UiBlock }
  | { readonly kind: "exploration-group"; readonly id: string; readonly blocks: readonly UiBlock[] };

/**
 * Groups consecutive safe read-only exploration tool blocks into collapsible clusters.
 * @experimental
 */
export function groupExplorationBlocks(
  blocks: readonly UiBlock[],
  pendingApprovalBlockIds: ReadonlySet<string>,
  minGroupSize = 2,
): readonly TranscriptRenderUnit[] {
  const units: TranscriptRenderUnit[] = [];
  let run: UiBlock[] = [];

  const flush = () => {
    if (run.length === 0) return;
    if (run.length >= minGroupSize && run[0]) {
      units.push({
        kind: "exploration-group",
        id: `explore:${run[0].id}`,
        blocks: run,
      });
    } else {
      for (const block of run) units.push({ kind: "single", block });
    }
    run = [];
  };

  for (const block of blocks) {
    if (isExplorationToolBlock(block, pendingApprovalBlockIds)) {
      run.push(block);
    } else {
      flush();
      units.push({ kind: "single", block });
    }
  }
  flush();
  return units;
}

/**
 * Builds a concise summary label for an exploration tool cluster (e.g. `read ×2, grep ×1`).
 * @experimental
 */
export function formatExplorationGroupSummary(blocks: readonly UiBlock[]): string {
  const counts = new Map<string, number>();
  let running = 0;
  for (const block of blocks) {
    const label = normalizeToolName(block.title) || "tool";
    counts.set(label, (counts.get(label) ?? 0) + 1);
    if (block.status === "running" || block.status === "streaming" || block.status === "queued") {
      running += 1;
    }
  }
  const breakdown = [...counts.entries()]
    .slice(0, 4)
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
    .join(" · ");
  const lead = running > 0 ? `正在探索 ${blocks.length} 项` : `已探索 ${blocks.length} 项`;
  return breakdown ? `${lead}（${breakdown}）` : lead;
}

export interface ExplorationGroupNode {
  readonly details: HTMLDetailsElement;
  readonly summaryText: HTMLElement;
  readonly body: HTMLElement;
}

export function createExplorationGroupNode(
  groupId: string,
  initialOpen: boolean,
  onToggle: (open: boolean) => void,
  onUserClick: () => void,
): ExplorationGroupNode {
  const details = element("details", "exploration-group");
  details.dataset.explorationGroupId = groupId;
  details.open = initialOpen;

  const summary = element("summary", "exploration-group-summary");
  const summaryText = element("span", "exploration-group-label");
  summary.append(icon("search"), summaryText, icon("expand"));
  summary.addEventListener("click", onUserClick);

  const body = element("div", "exploration-group-body");
  details.append(summary, body);
  details.addEventListener("toggle", () => {
    if (details.isConnected) onToggle(details.open);
  });

  return { details, summaryText, body };
}

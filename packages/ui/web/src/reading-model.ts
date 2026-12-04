import type { UiBlock, UiInteraction } from "@sortedyuan/ui-client";

const EXCEPTIONAL_STATUSES = new Set([
  "failed",
  "unknown",
  "interrupted",
  "denied",
  "cancelled",
  "not-started",
  "awaiting-approval",
]);

/** @experimental */
export const DEFAULT_TRANSCRIPT_WINDOW_SIZE = 120;

/** @experimental */
export function isExceptionalBlock(block: Pick<UiBlock, "status">): boolean {
  return EXCEPTIONAL_STATUSES.has(block.status ?? "");
}

/** @experimental */
export function dedupeBlocks(blocks: readonly UiBlock[]): UiBlock[] {
  return [...new Map(blocks.map((block) => [block.id, block])).values()];
}

/** @experimental */
export interface RunBlockGroup {
  readonly key: string;
  readonly blocks: readonly UiBlock[];
}

/** @experimental */
export function groupBlocksByRun(blocks: readonly UiBlock[]): readonly RunBlockGroup[] {
  const grouped = new Map<string, UiBlock[]>();
  let last = "unassigned";
  for (const block of blocks) {
    const key = block.runId ?? (block.kind === "user" ? `request:${block.id}` : last);
    last = key;
    const list = grouped.get(key);
    if (list) list.push(block);
    else grouped.set(key, [block]);
  }
  return [...grouped.entries()].map(([key, list]) => ({ key, blocks: list }));
}

/** @experimental */
export interface ReadingSummaryStats {
  readonly toolCount: number;
  readonly runningTools: number;
  readonly pendingApprovals: number;
  readonly exceptionalTools: number;
}

/** @experimental */
export function computeReadingStats(
  blocks: readonly UiBlock[],
  interactions: readonly UiInteraction[],
): ReadingSummaryStats {
  let toolCount = 0;
  let runningTools = 0;
  let exceptionalTools = 0;
  for (const block of blocks) {
    if (block.kind !== "tool") continue;
    toolCount += 1;
    if (block.status === "running") runningTools += 1;
    if (isExceptionalBlock(block) && block.status !== "awaiting-approval") exceptionalTools += 1;
  }
  return {
    toolCount,
    runningTools,
    pendingApprovals: interactions.length,
    exceptionalTools,
  };
}

/** @experimental */
export interface ScrollMetrics {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

/** @experimental */
export interface ScrollFollowState {
  readonly following: boolean;
  readonly unread: boolean;
}

/** @experimental */
export function computeScrollFollowState(
  current: ScrollFollowState,
  metrics: ScrollMetrics,
  thresholdPx = 80,
): ScrollFollowState {
  const following = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight < thresholdPx;
  return {
    following,
    unread: following ? false : current.unread,
  };
}

/** @experimental */
export interface TranscriptWindowSlice {
  readonly rendered: readonly UiBlock[];
  readonly hiddenCount: number;
}

/**
 * Slices long transcripts to keep initial DOM size bounded while preserving search/filter completeness.
 * @experimental
 */
export function computeTranscriptWindow(
  blocks: readonly UiBlock[],
  windowSize: number,
  options?: { readonly disableWindowing?: boolean },
): TranscriptWindowSlice {
  if (options?.disableWindowing || windowSize <= 0 || blocks.length <= windowSize) {
    return { rendered: blocks, hiddenCount: 0 };
  }
  const hiddenCount = blocks.length - windowSize;
  return {
    rendered: blocks.slice(hiddenCount),
    hiddenCount,
  };
}

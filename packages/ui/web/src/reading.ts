import type { UiBlock, UiClient, UiClientState, UiForkPoint } from "@sortedyuan/ui-client";
import { approvalCard, button, element, type WebUiExtensions } from "./components.js";
import { buildBlockNodeEntry, type BlockNodeEntry } from "./reading-block.js";
import { bindReadingShortcuts, createReadingControls, syncReadingControls } from "./reading-controls.js";
import {
  computeReadingStats,
  computeScrollFollowState,
  computeTranscriptWindow,
  dedupeBlocks,
  DEFAULT_TRANSCRIPT_WINDOW_SIZE,
  groupBlocksByRun,
  isExceptionalBlock,
} from "./reading-model.js";
import { createUiTasks } from "./tasks.js";
import type { WebUiLocale } from "./types.js";
import { readingText } from "./ui-text.js";
import {
  createExplorationGroupNode,
  formatExplorationGroupSummary,
  groupExplorationBlocks,
  type ExplorationGroupNode,
} from "./tool-group.js";

const WINDOW_STEP = 100;

/** View-local reading state. No selection, cancellation or execution commands are issued here. */
export function createTranscriptReader(
  client: UiClient,
  elements: { scroll: HTMLElement; messages: HTMLElement; approvals: HTMLElement },
  extensions: WebUiExtensions,
  inspect: (block: UiBlock) => void,
  showError: (error: unknown) => void,
  versions?: { fork(point: UiForkPoint): void; changes(runId: string): void },
  locale?: WebUiLocale,
) {
  const { scroll, messages, approvals } = elements;
  const copy = readingText(locale);
  const tasks = createUiTasks(showError);
  const controller = new AbortController();

  const controls = createReadingControls({
    onToggleTools: () => setToolsOpen(!toolsOpen, true),
    onJumpApproval: () => {
      following = false;
      approvals.scrollIntoView({ block: "start" });
      approvals.querySelector("button")?.focus();
    },
    onLatest: () => {
      following = true;
      unread = false;
      pinBottom();
      updateControls();
    },
    onExpandAll: () => expand(true),
    onCollapseAll: () => expand(false),
    onClearSearch: () => {
      search.value = "";
      tasks.run(loadHistory(false));
    },
    onLoadMore: () => tasks.run(loadHistory(true)),
    onShowEarlierChunk: () => {
      following = false;
      renderWindowSize += WINDOW_STEP;
      render();
    },
    ...(locale ? { locale } : {}),
  });
  const { toggleButton, toolbar, summary, onlyErrors, historyControls, searchForm, search, info, showEarlierChunk } =
    controls;
  scroll.prepend(historyControls);

  let state = client.state;
  let scope = "";
  let disposed = false;
  let requestId = 0;
  let loading = false;
  let older: UiBlock[] = [];
  let results: UiBlock[] | null = null;
  let query = "";
  let cursor: string | null = null;
  let total = 0;
  let following = true;
  let restoring = false;
  let unread = false;
  let initialized = false;
  let defaultExpanded = false;
  let toolsOpen = false;
  let restoreRaf = 0;
  let renderWindowSize = DEFAULT_TRANSCRIPT_WINDOW_SIZE;

  const toolOpen = new Map<string, boolean>();
  const groupClosed = new Set<string>();
  const exploreOpen = new Map<string, boolean>();
  const previousSignatures = new Map<string, string>();
  let previousInteractions = "";
  const nodes = new Map<string, BlockNodeEntry>();
  const exploreNodes = new Map<string, ExplorationGroupNode>();
  const groups = new Map<
    string,
    { root: HTMLElement; header: HTMLElement; body: HTMLElement; toggle: HTMLButtonElement }
  >();
  let visible: UiBlock[] = [];

  function pinBottom() {
    if (restoreRaf) cancelAnimationFrame(restoreRaf);
    restoring = true;
    scroll.scrollTop = scroll.scrollHeight;
    restoreRaf = requestAnimationFrame(() => {
      restoring = false;
      restoreRaf = 0;
    });
  }

  scroll.addEventListener(
    "scroll",
    () => {
      if (restoring) return;
      const next = computeScrollFollowState({ following, unread }, scroll);
      following = next.following;
      unread = next.unread;
      updateControls();
    },
    { signal: controller.signal },
  );

  function setToolsOpen(open: boolean, focusSearch = false) {
    toolsOpen = open;
    render();
    if (open && focusSearch && !searchForm.hidden) {
      search.focus();
      search.select();
    }
  }

  bindReadingShortcuts({
    toolbar,
    historyControls,
    toggleButton,
    isOpen: () => toolsOpen,
    hasContent: () => visible.length > 0,
    hasActiveFilter: () => Boolean(query) || onlyErrors.checked,
    setOpen: setToolsOpen,
    signal: controller.signal,
  });

  function updateControls() {
    syncReadingControls(
      controls,
      {
        hasHistory: Boolean(state.snapshot?.reads?.history),
        hasSelected: Boolean(state.snapshot?.selectedId),
        connected: state.connection === "connected",
        selecting: state.selecting,
        loading,
        cursor,
        query,
        following,
        unread,
        blockCount: state.snapshot?.blocks.length ?? 0,
        interactionCount: state.snapshot?.interactions.length ?? 0,
        visibleCount: visible.length,
        hasTools: visible.some((block) => block.kind === "tool"),
        toolsOpen,
      },
      copy,
    );
  }

  async function loadHistory(append: boolean) {
    const requestedQuery = search.value.trim();
    const id = ++requestId;
    const selection = scope;
    loading = true;
    info.textContent = copy.loading;
    updateControls();
    try {
      const page = await client.readHistory(requestedQuery, append ? (cursor ?? undefined) : undefined);
      if (disposed || id !== requestId || selection !== scope) return;
      query = requestedQuery;
      cursor = page.nextCursor;
      total = page.total;
      if (query) {
        results = dedupeBlocks([...page.items, ...(append ? (results ?? []) : [])]);
      } else {
        results = null;
        older = append ? dedupeBlocks([...page.items, ...older, ...(state.snapshot?.blocks ?? [])]) : [...page.items];
        renderWindowSize = Math.max(renderWindowSize, older.length + (state.snapshot?.blocks.length ?? 0));
      }
      following = false;
      render();
      info.textContent = query
        ? `匹配 ${total} 条 · 搜索结果只读，重新搜索可刷新`
        : `已加载 ${visible.length} / ${total} 条`;
    } catch (error) {
      if (id === requestId && selection === scope) {
        info.textContent = error instanceof Error ? error.message : "读取失败；可重新搜索或重试。";
      }
    } finally {
      if (id === requestId) {
        loading = false;
        updateControls();
      }
    }
  }

  searchForm.onsubmit = (event) => {
    event.preventDefault();
    tasks.run(loadHistory(false));
  };
  onlyErrors.onchange = () => {
    following = false;
    render();
  };

  function expand(value: boolean) {
    following = false;
    defaultExpanded = value;
    for (const block of visible) if (block.kind === "tool") toolOpen.set(block.id, value);
    for (const key of exploreNodes.keys()) exploreOpen.set(key, value);
    if (value) groupClosed.clear();
    else for (const key of groups.keys()) groupClosed.add(key);
    render();
  }

  function render() {
    const snapshot = state.snapshot;
    let anchor: HTMLElement | undefined;
    let offset: number | undefined;
    const oldTop = scroll.scrollTop;
    if (!following || query) {
      const top = scroll.getBoundingClientRect().top;
      const bottom = scroll.getBoundingClientRect().bottom;
      anchor = [...messages.querySelectorAll<HTMLElement>("article[data-id]")].find(
        (node) =>
          !node.closest("[hidden]") &&
          node.getBoundingClientRect().bottom > top &&
          node.getBoundingClientRect().top < bottom,
      );
      offset = anchor?.getBoundingClientRect().top;
    }

    visible = results ?? dedupeBlocks([...older, ...(snapshot?.blocks ?? [])]);
    const currentSignatures = new Map<string, string>(
      (snapshot?.blocks ?? []).map((block) => [block.id, JSON.stringify(block)]),
    );
    const currentInteractions = JSON.stringify(snapshot?.interactions ?? []);
    let contentChanged = false;
    if (initialized) {
      if (currentInteractions !== previousInteractions || currentSignatures.size !== previousSignatures.size) {
        contentChanged = true;
      } else {
        for (const [id, sig] of currentSignatures) {
          if (previousSignatures.get(id) !== sig) {
            contentChanged = true;
            break;
          }
        }
      }
    }
    previousSignatures.clear();
    for (const [id, sig] of currentSignatures) previousSignatures.set(id, sig);
    previousInteractions = currentInteractions;

    const stats = computeReadingStats(visible, snapshot?.interactions ?? []);
    summary.textContent = copy.summary(
      stats.toolCount,
      stats.runningTools,
      stats.pendingApprovals,
      stats.exceptionalTools,
    );

    const windowSlice = computeTranscriptWindow(visible, renderWindowSize, {
      disableWindowing: Boolean(query) || onlyErrors.checked,
    });
    showEarlierChunk.hidden = windowSlice.hiddenCount === 0;
    if (windowSlice.hiddenCount > 0) {
      showEarlierChunk.textContent = `显示更早的 ${windowSlice.hiddenCount} 条已加载记录`;
    }

    const pendingApprovalBlockIds = new Set((snapshot?.interactions ?? []).map((item) => item.blockId));
    const groupedList = groupBlocksByRun(windowSlice.rendered);
    const groupedKeys = new Set(groupedList.map((entry) => entry.key));
    const hasChangesView = snapshot?.commands.includes("changes.view") ?? false;
    const hasSessionFork = snapshot?.commands.includes("session.fork") ?? false;
    const actionsDisabled = state.connection !== "connected" || state.busy || state.selecting;
    const activeIds = new Set<string>();
    const activeExploreIds = new Set<string>();

    const ensureBlockEntry = (block: UiBlock): BlockNodeEntry => {
      activeIds.add(block.id);
      let entry = nodes.get(block.id);
      const signature = currentSignatures.get(block.id) ?? JSON.stringify(block);
      const point =
        block.kind === "assistant" && block.runId
          ? snapshot?.forkPoints?.find((item) => item.sessionId === snapshot.selectedId && item.blockId === block.id)
          : undefined;
      const blockContextKey = block.kind === "assistant" ? JSON.stringify(point ?? null) : "";
      if (!entry || entry.contextKey !== blockContextKey || entry.signature !== signature) {
        const nextEntry = buildBlockNodeEntry({
          block,
          signature,
          blockContextKey,
          point,
          state,
          client,
          extensions,
          inspect,
          ...(versions ? { versions } : {}),
          toolOpen,
          defaultExpanded,
          nodes,
          onSummaryClick: () => {
            following = false;
          },
        });
        if (entry) entry.node.replaceWith(nextEntry.node);
        entry = nextEntry;
        nodes.set(block.id, entry);
      }
      if (entry.forkButton) {
        entry.forkButton.button.disabled = !entry.forkButton.available || actionsDisabled || !hasSessionFork;
      }
      if (entry.changesButton) {
        entry.changesButton.hidden = !hasChangesView;
        entry.changesButton.disabled = actionsDisabled;
      }
      if (block.kind === "tool") {
        const detailsEl = entry.node.querySelector("details");
        if (detailsEl) detailsEl.open = toolOpen.get(block.id) ?? defaultExpanded;
      }
      return entry;
    };

    let groupIndex = 0;
    for (const { key, blocks: list } of groupedList) {
      if (onlyErrors.checked && !list.some(isExceptionalBlock)) continue;
      let group = groups.get(key);
      if (!group) {
        const root = element("section", "run-group");
        const header = element("div", "run-heading");
        const body = element("div", "run-body");
        const toggle = button(
          "",
          () => {
            following = false;
            if (groupClosed.has(key)) groupClosed.delete(key);
            else groupClosed.add(key);
            render();
          },
          "text-button run-toggle",
        );
        header.append(toggle);
        root.append(header, body);
        group = { root, header, body, toggle };
        groups.set(key, group);
      }
      const title =
        list.find((b) => b.kind === "user")?.text.slice(0, 48) || (key === "unassigned" ? "任务记录" : `运行 ${key}`);
      const groupTools = list.filter((b) => b.kind === "tool");
      const waiting = snapshot?.interactions.filter((request) => request.runId === key).length ?? 0;
      const failures = groupTools.filter((b) => isExceptionalBlock(b) && b.status !== "awaiting-approval").length;
      const caption = `${groupClosed.has(key) ? "展开" : "收起"} · ${title} · ${groupTools.length} 次工具调用${waiting ? ` · 待审批 ${waiting}` : ""}${failures ? ` · 异常 ${failures}` : ""}`;
      if (group.toggle.textContent !== caption) group.toggle.textContent = caption;
      group.toggle.setAttribute("aria-expanded", String(!groupClosed.has(key)));
      group.header.hidden = !groupClosed.has(key) && !toolsOpen;
      group.body.hidden = groupClosed.has(key);
      if (messages.children[groupIndex] !== group.root) {
        messages.insertBefore(group.root, messages.children[groupIndex] ?? null);
      }
      groupIndex++;

      const filtered = onlyErrors.checked
        ? list.filter((block) => block.kind === "user" || isExceptionalBlock(block))
        : list;
      const units = groupExplorationBlocks(filtered, pendingApprovalBlockIds);
      let index = 0;
      for (const unit of units) {
        if (unit.kind === "single") {
          const entry = ensureBlockEntry(unit.block);
          if (group.body.children[index] !== entry.node) {
            group.body.insertBefore(entry.node, group.body.children[index] ?? null);
          }
          index++;
          continue;
        }
        activeExploreIds.add(unit.id);
        let cluster = exploreNodes.get(unit.id);
        if (!cluster) {
          cluster = createExplorationGroupNode(
            unit.id,
            exploreOpen.get(unit.id) ?? defaultExpanded,
            (open) => exploreOpen.set(unit.id, open),
            () => {
              following = false;
            },
          );
          exploreNodes.set(unit.id, cluster);
        }
        cluster.details.open = exploreOpen.get(unit.id) ?? defaultExpanded;
        cluster.details.dataset.explorationCount = String(unit.blocks.length);
        const label = formatExplorationGroupSummary(unit.blocks);
        if (cluster.summaryText.textContent !== label) cluster.summaryText.textContent = label;
        let childIndex = 0;
        for (const block of unit.blocks) {
          const entry = ensureBlockEntry(block);
          if (cluster.body.children[childIndex] !== entry.node) {
            cluster.body.insertBefore(entry.node, cluster.body.children[childIndex] ?? null);
          }
          childIndex++;
        }
        if (group.body.children[index] !== cluster.details) {
          group.body.insertBefore(cluster.details, group.body.children[index] ?? null);
        }
        index++;
      }
    }

    for (const [id, entry] of nodes) {
      if (!activeIds.has(id)) {
        entry.node.remove();
        nodes.delete(id);
      }
    }
    for (const [id, cluster] of exploreNodes) {
      if (!activeExploreIds.has(id)) {
        cluster.details.remove();
        exploreNodes.delete(id);
      }
    }
    for (const [key, group] of groups) {
      const entry = groupedList.find((item) => item.key === key);
      if (!groupedKeys.has(key) || !entry || (onlyErrors.checked && !entry.blocks.some(isExceptionalBlock))) {
        group.root.remove();
        groups.delete(key);
      }
    }

    const approvalsDisabled =
      state.connection !== "connected" ||
      state.busy ||
      state.selecting ||
      !snapshot?.commands.includes("approval.resolve");
    const approvalsKey = JSON.stringify([snapshot?.interactions, approvalsDisabled, snapshot?.commands]);
    if (approvals.dataset.signature !== approvalsKey) {
      approvals.dataset.signature = approvalsKey;
      approvals.replaceChildren(
        ...(snapshot?.interactions ?? []).map((request) =>
          approvalCard(
            request,
            (decision, feedback) => {
              tasks.run(
                client.command(
                  "approval.resolve",
                  { id: request.id, decision },
                  undefined,
                  feedback ? { feedback } : undefined,
                ),
              );
            },
            approvalsDisabled,
            extensions,
            { state, command: client.command.bind(client) },
          ),
        ),
      );
    }

    if (initialized && !following && contentChanged) unread = true;
    initialized = true;
    restoring = true;
    if (following && !query) scroll.scrollTop = scroll.scrollHeight;
    else if (anchor?.isConnected && offset !== undefined)
      scroll.scrollTop += anchor.getBoundingClientRect().top - offset;
    else scroll.scrollTop = oldTop;
    if (restoreRaf) cancelAnimationFrame(restoreRaf);
    restoreRaf = requestAnimationFrame(() => {
      restoring = false;
      restoreRaf = 0;
    });
    updateControls();
  }

  return {
    toggleButton,
    toolbar,
    toggleDetails: () => expand(!defaultExpanded),
    getLoadedBlocks: (): readonly UiBlock[] => visible,
    update(next: UiClientState) {
      state = next;
      const nextScope = `${next.snapshot?.hostId ?? ""}:${next.snapshot?.selectedId ?? ""}`;
      if (scope !== nextScope) {
        scope = nextScope;
        requestId++;
        loading = false;
        older = [];
        results = null;
        query = "";
        toolsOpen = false;
        search.value = "";
        info.textContent = "";
        cursor = next.snapshot?.historyPage?.nextCursor ?? null;
        following = true;
        unread = false;
        initialized = false;
        renderWindowSize = DEFAULT_TRANSCRIPT_WINDOW_SIZE;
        toolOpen.clear();
        groupClosed.clear();
        exploreOpen.clear();
        nodes.clear();
        exploreNodes.clear();
        groups.clear();
        messages.replaceChildren();
        previousSignatures.clear();
        previousInteractions = "";
      } else if (!older.length && results === null) {
        cursor = next.snapshot?.historyPage?.nextCursor ?? null;
      }
      if (older.length && results === null) older = dedupeBlocks([...older, ...(next.snapshot?.blocks ?? [])]);
      total = next.snapshot?.historyPage?.total ?? next.snapshot?.blocks.length ?? 0;
      render();
    },
    async dispose() {
      disposed = true;
      requestId++;
      controller.abort();
      if (restoreRaf) {
        cancelAnimationFrame(restoreRaf);
        restoreRaf = 0;
      }
      toolOpen.clear();
      groupClosed.clear();
      exploreOpen.clear();
      nodes.clear();
      exploreNodes.clear();
      groups.clear();
      previousSignatures.clear();
      previousInteractions = "";
      await tasks.close();
    },
  };
}

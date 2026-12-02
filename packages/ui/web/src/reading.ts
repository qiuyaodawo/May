import type { UiBlock, UiClient, UiClientState, UiForkPoint } from "@sortedyuan/ui-client";
import { approvalCard, button, element, type WebUiExtensions } from "./components.js";
import { buildBlockNodeEntry, type BlockNodeEntry } from "./reading-block.js";
import { createUiTasks } from "./tasks.js";
import {
  createExplorationGroupNode,
  formatExplorationGroupSummary,
  groupExplorationBlocks,
  type ExplorationGroupNode,
} from "./tool-group.js";

const exceptional = (block: UiBlock) =>
  ["failed", "unknown", "interrupted", "denied", "cancelled", "not-started", "awaiting-approval"].includes(
    block.status ?? "",
  );
function unique(blocks: readonly UiBlock[]): UiBlock[] {
  return [...new Map(blocks.map((block) => [block.id, block])).values()];
}

/** View-local reading state. No selection, cancellation or execution commands are issued here. */
export function createTranscriptReader(
  client: UiClient,
  elements: { scroll: HTMLElement; messages: HTMLElement; approvals: HTMLElement },
  extensions: WebUiExtensions,
  inspect: (block: UiBlock) => void,
  showError: (error: unknown) => void,
  versions?: { fork(point: UiForkPoint): void; changes(runId: string): void },
) {
  const { scroll, messages, approvals } = elements;
  const tasks = createUiTasks(showError);
  const toolbar = element("div", "reading-toolbar");
  toolbar.setAttribute("aria-label", "执行过程阅读");
  const summary = element("span", "reading-summary");
  summary.setAttribute("aria-live", "polite");
  const onlyErrors = element("input");
  onlyErrors.type = "checkbox";
  const errorLabel = element("label", "reading-filter");
  errorLabel.append(onlyErrors, document.createTextNode("只看异常"));
  const jumpApproval = button("定位待审批", () => {
    following = false;
    approvals.scrollIntoView({ block: "start" });
    approvals.querySelector("button")?.focus();
  });
  const latest = button("回到最新", () => {
    following = true;
    unread = false;
    pinBottom();
    updateControls();
  });
  latest.hidden = true;
  const toolControls = [
    summary,
    button("展开全部", () => expand(true)),
    button("收起全部", () => expand(false)),
    errorLabel,
  ];
  toolbar.append(...toolControls, jumpApproval, latest);
  const historyControls = element("div", "history-controls");
  const searchForm = element("form", "history-search");
  const search = element("input");
  search.type = "search";
  search.maxLength = 256;
  search.placeholder = "搜索当前会话或任务的内容";
  search.setAttribute("aria-label", "搜索历史内容");
  const submit = element("button", "button", "搜索内容");
  submit.type = "submit";
  const clear = button("清除搜索", () => {
    search.value = "";
    tasks.run(loadHistory(false));
  });
  searchForm.append(search, submit, clear);
  const more = button("加载更早记录", () => {
    tasks.run(loadHistory(true));
  });
  const info = element("span", "history-info");
  info.setAttribute("role", "status");
  historyControls.append(searchForm, more, info);
  scroll.prepend(historyControls);
  let state = client.state,
    scope = "",
    disposed = false,
    requestId = 0,
    loading = false;
  let older: UiBlock[] = [],
    results: UiBlock[] | null = null,
    query = "",
    cursor: string | null = null,
    total = 0;
  let following = true,
    restoring = false,
    unread = false,
    initialized = false,
    defaultExpanded = false,
    restoreRaf = 0;
  const toolOpen = new Map<string, boolean>(),
    groupClosed = new Set<string>(),
    exploreOpen = new Map<string, boolean>();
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
  const onScroll = () => {
    if (!restoring) {
      following = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
      if (following) unread = false;
      updateControls();
    }
  };
  scroll.addEventListener("scroll", onScroll);
  function updateControls() {
    more.hidden = !state.snapshot?.reads?.history || !cursor;
    more.disabled = loading || state.connection !== "connected" || state.selecting;
    more.textContent = query ? "加载更多匹配记录" : "加载更早记录";
    submit.disabled = loading || !state.snapshot?.selectedId || state.connection !== "connected" || state.selecting;
    searchForm.hidden = !state.snapshot?.reads?.history || (!visible.length && !query);
    clear.hidden = !query;
    latest.hidden = following || !state.snapshot?.blocks.length;
    latest.textContent = unread ? "有新内容 · 回到最新" : "回到最新";
    jumpApproval.hidden = !state.snapshot?.interactions.length;
    jumpApproval.textContent = `定位待审批（${state.snapshot?.interactions.length ?? 0}）`;
    const noTools = !visible.some((block) => block.kind === "tool") && !onlyErrors.checked;
    for (const control of toolControls) control.hidden = noTools;
    toolbar.hidden = [...toolbar.children].every((child) => (child as HTMLElement).hidden);
  }
  async function loadHistory(append: boolean) {
    const requestedQuery = search.value.trim(),
      id = ++requestId,
      selection = scope;
    loading = true;
    info.textContent = "正在读取…";
    updateControls();
    try {
      const page = await client.readHistory(requestedQuery, append ? (cursor ?? undefined) : undefined);
      if (disposed || id !== requestId || selection !== scope) return;
      query = requestedQuery;
      cursor = page.nextCursor;
      total = page.total;
      if (query) results = unique([...page.items, ...(append ? (results ?? []) : [])]);
      else {
        results = null;
        older = append ? unique([...page.items, ...older, ...(state.snapshot?.blocks ?? [])]) : [...page.items];
      }
      following = false;
      render();
      info.textContent = query
        ? `匹配 ${total} 条 · 搜索结果只读，重新搜索可刷新`
        : `已加载 ${visible.length} / ${total} 条`;
    } catch (error) {
      if (id === requestId && selection === scope)
        info.textContent = error instanceof Error ? error.message : "读取失败；可重新搜索或重试。";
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
    visible = results ?? unique([...older, ...(snapshot?.blocks ?? [])]);
    const currentSignatures = new Map<string, string>(
      (snapshot?.blocks ?? []).map((block) => [block.id, JSON.stringify(block)]),
    );
    const currentInteractions = JSON.stringify(snapshot?.interactions ?? []);
    let contentChanged = false;
    if (initialized) {
      if (currentInteractions !== previousInteractions) {
        contentChanged = true;
      } else if (currentSignatures.size !== previousSignatures.size) {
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
    const tools = visible.filter((b) => b.kind === "tool");
    summary.textContent = `已载入 ${tools.length} 次工具调用 · 运行中 ${tools.filter((b) => b.status === "running").length} · 待审批 ${snapshot?.interactions.length ?? 0} · 异常 ${tools.filter((b) => exceptional(b) && b.status !== "awaiting-approval").length}`;
    const pendingApprovalBlockIds = new Set((snapshot?.interactions ?? []).map((item) => item.blockId));
    const grouped = new Map<string, UiBlock[]>();
    let last = "unassigned";
    for (const block of visible) {
      const key = block.runId ?? (block.kind === "user" ? `request:${block.id}` : last);
      last = key;
      const list = grouped.get(key) ?? [];
      list.push(block);
      grouped.set(key, list);
    }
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
    for (const [key, list] of grouped) {
      if (onlyErrors.checked && !list.some(exceptional)) continue;
      let group = groups.get(key);
      if (!group) {
        const root = element("section", "run-group"),
          header = element("div", "run-heading"),
          body = element("div", "run-body");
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
      const failures = groupTools.filter((b) => exceptional(b) && b.status !== "awaiting-approval").length;
      const caption = `${groupClosed.has(key) ? "展开" : "收起"} · ${title} · ${groupTools.length} 次工具调用${waiting ? ` · 待审批 ${waiting}` : ""}${failures ? ` · 异常 ${failures}` : ""}`;
      if (group.toggle.textContent !== caption) group.toggle.textContent = caption;
      group.toggle.setAttribute("aria-expanded", String(!groupClosed.has(key)));
      group.body.hidden = groupClosed.has(key);
      if (messages.children[groupIndex] !== group.root)
        messages.insertBefore(group.root, messages.children[groupIndex] ?? null);
      groupIndex++;

      const filtered = onlyErrors.checked ? list.filter((block) => block.kind === "user" || exceptional(block)) : list;
      const units = groupExplorationBlocks(filtered, pendingApprovalBlockIds);
      let index = 0;
      for (const unit of units) {
        if (unit.kind === "single") {
          const entry = ensureBlockEntry(unit.block);
          if (group.body.children[index] !== entry.node)
            group.body.insertBefore(entry.node, group.body.children[index] ?? null);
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
          if (cluster.body.children[childIndex] !== entry.node)
            cluster.body.insertBefore(entry.node, cluster.body.children[childIndex] ?? null);
          childIndex++;
        }
        if (group.body.children[index] !== cluster.details)
          group.body.insertBefore(cluster.details, group.body.children[index] ?? null);
        index++;
      }
    }
    for (const [id, entry] of nodes)
      if (!activeIds.has(id)) {
        entry.node.remove();
        nodes.delete(id);
      }
    for (const [id, cluster] of exploreNodes)
      if (!activeExploreIds.has(id)) {
        cluster.details.remove();
        exploreNodes.delete(id);
      }
    for (const [key, group] of groups) {
      const groupedList = grouped.get(key);
      if (!groupedList || (onlyErrors.checked && !groupedList.some(exceptional))) {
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
    if (initialized && !following && contentChanged) {
      unread = true;
    }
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
        search.value = "";
        info.textContent = "";
        cursor = next.snapshot?.historyPage?.nextCursor ?? null;
        following = true;
        unread = false;
        initialized = false;
        toolOpen.clear();
        groupClosed.clear();
        exploreOpen.clear();
        nodes.clear();
        exploreNodes.clear();
        groups.clear();
        messages.replaceChildren();
        previousSignatures.clear();
        previousInteractions = "";
      } else if (!older.length && results === null) cursor = next.snapshot?.historyPage?.nextCursor ?? null;
      if (older.length && results === null) older = unique([...older, ...(next.snapshot?.blocks ?? [])]);
      total = next.snapshot?.historyPage?.total ?? next.snapshot?.blocks.length ?? 0;
      render();
    },
    async dispose() {
      disposed = true;
      requestId++;
      scroll.removeEventListener("scroll", onScroll);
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

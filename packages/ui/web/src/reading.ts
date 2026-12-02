import type { UiBlock, UiClient, UiClientState, UiForkPoint } from "@sortedyuan/ui-client";
import { approvalCard, button, element, transcriptBlock, type WebUiExtensions } from "./components.js";
import { createUiTasks } from "./tasks.js";

const preview = (text: string, limit: number) =>
  text.length > limit ? text.slice(0, limit) + "\n…（预览已截断，完整内容见详情）" : text;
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
    groupClosed = new Set<string>();
  const previousSignatures = new Map<string, string>();
  let previousInteractions = "";
  interface BlockNodeEntry {
    signature: string;
    node: HTMLElement;
    contextKey: string;
    forkButton?: { readonly button: HTMLButtonElement; readonly available: boolean };
    changesButton?: HTMLButtonElement;
  }
  const nodes = new Map<string, BlockNodeEntry>();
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
      let index = 0;
      for (const block of list) {
        if (onlyErrors.checked && block.kind !== "user" && !exceptional(block)) continue;
        activeIds.add(block.id);
        let entry = nodes.get(block.id);
        const signature = currentSignatures.get(block.id) ?? JSON.stringify(block);
        const point =
          block.kind === "assistant" && block.runId
            ? snapshot?.forkPoints?.find((item) => item.sessionId === snapshot.selectedId && item.blockId === block.id)
            : undefined;
        const blockContextKey = block.kind === "assistant" ? JSON.stringify(point ?? null) : "";
        if (!entry || entry.contextKey !== blockContextKey || entry.signature !== signature) {
          // 保持简明内容，详细数据展示在检查器中
          const { presentation: _presentation, ...withoutPresentation } = block;
          const compact: UiBlock =
            block.kind === "tool"
              ? {
                  ...withoutPresentation,
                  input: preview(block.input ?? "", 400),
                  text: preview(block.text, 800),
                  ...(block.diagnostic
                    ? { diagnostic: { ...block.diagnostic, message: preview(block.diagnostic.message, 800) } }
                    : {}),
                }
              : block;
          const node = transcriptBlock(compact, block.kind === "tool" ? {} : extensions, {
            state,
            command: client.command.bind(client),
            readMedia: client.readMedia.bind(client),
          });
          let forkButton: { readonly button: HTMLButtonElement; readonly available: boolean } | undefined;
          let changesButton: HTMLButtonElement | undefined;
          if (point && versions) {
            const footer = element("div", "reply-version-actions");
            if (point.branch || point.commit)
              footer.append(
                element(
                  "span",
                  "checkpoint-version",
                  [point.branch, point.commit?.slice(0, 12)].filter(Boolean).join(" · "),
                ),
              );
            const fork = button("创建分支", () => versions.fork(point), "text-button");
            fork.title = point.reason ?? "从这次完整回复继续";
            forkButton = { button: fork, available: point.available };
            footer.append(fork);
            const changes = button("本轮文件变化", () => versions.changes(point.runId), "text-button");
            changesButton = changes;
            footer.append(changes);
            node.append(footer);
          }
          if (block.kind === "tool") {
            const details = node.querySelector("details")!;
            details.open = toolOpen.get(block.id) ?? defaultExpanded;
            details.addEventListener("toggle", () => {
              if (details.isConnected && nodes.get(block.id)?.node === node) toolOpen.set(block.id, details.open);
            });
            details.querySelector("summary")!.addEventListener("click", () => {
              following = false;
            });
          }
          if (block.kind === "tool" || block.kind === "assistant" || block.text.length > 1200 || block.diagnostic) {
            const action = button("查看详情", () => inspect(block), "text-button inspect-tool message-action-btn");
            action.setAttribute(
              "aria-label",
              `查看 ${block.title ?? (block.kind === "tool" ? "工具" : block.kind === "assistant" ? "回答" : "记录")} 详情`,
            );
            const actionsRow = block.kind === "assistant" ? node.querySelector(".message-actions") : null;
            if (actionsRow) actionsRow.append(action);
            else node.append(action);
          }
          if (entry) entry.node.replaceWith(node);
          entry = {
            signature,
            node,
            contextKey: blockContextKey,
            ...(forkButton ? { forkButton } : {}),
            ...(changesButton ? { changesButton } : {}),
          };
          nodes.set(block.id, entry);
        }
        if (entry.forkButton) {
          entry.forkButton.button.disabled = !entry.forkButton.available || actionsDisabled || !hasSessionFork;
        }
        if (entry.changesButton) {
          entry.changesButton.hidden = !hasChangesView;
          entry.changesButton.disabled = actionsDisabled;
        }
        if (block.kind === "tool")
          entry.node.querySelector("details")!.open = toolOpen.get(block.id) ?? defaultExpanded;
        if (group.body.children[index] !== entry.node)
          group.body.insertBefore(entry.node, group.body.children[index] ?? null);
        index++;
      }
    }
    for (const [id, entry] of nodes)
      if (!activeIds.has(id)) {
        entry.node.remove();
        nodes.delete(id);
      }
    for (const [key, group] of groups)
      if (!grouped.has(key) || (onlyErrors.checked && !grouped.get(key)!.some(exceptional))) {
        group.root.remove();
        groups.delete(key);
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
            (decision) => {
              tasks.run(client.command("approval.resolve", { id: request.id, decision }));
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
        nodes.clear();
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
      nodes.clear();
      groups.clear();
      previousSignatures.clear();
      previousInteractions = "";
      await tasks.close();
    },
  };
}

import type { WebUiLocale } from "./types.js";

export function isEnglish(locale?: WebUiLocale): boolean {
  return locale === "en";
}

export function themeModeLabel(mode: "system" | "dark" | "light", locale?: WebUiLocale): string {
  if (isEnglish(locale)) {
    return mode === "dark" ? "Dark" : mode === "light" ? "Light" : "System";
  }
  return mode === "dark" ? "深色" : mode === "light" ? "浅色" : "跟随系统";
}

export function themeToggleTitle(mode: "system" | "dark" | "light", locale?: WebUiLocale): string {
  const label = themeModeLabel(mode, locale);
  return isEnglish(locale) ? `Appearance: ${label} (click to switch)` : `外观模式：${label}（点击切换）`;
}

export function composerText(locale?: WebUiLocale) {
  if (isEnglish(locale)) {
    return {
      placeholder: "Describe a task or type / command · Enter to send",
      inputAriaLabel: "Message input",
      sendAriaLabel: "Send message",
      cancelAriaLabel: "Cancel current run",
    };
  }
  return {
    placeholder: "描述任务或输入 / 命令 · Enter 发送",
    inputAriaLabel: "消息输入",
    sendAriaLabel: "发送消息",
    cancelAriaLabel: "取消当前运行",
  };
}

export function readingText(locale?: WebUiLocale) {
  if (isEnglish(locale)) {
    return {
      toolbarLabel: "Execution reading",
      toggleTools: "Filter and search transcript",
      onlyErrors: "Errors only",
      jumpApproval: (count: number) => `Jump to approval (${count})`,
      latest: "Jump to latest",
      latestUnread: "New updates · Latest",
      expandAll: "Expand all",
      collapseAll: "Collapse all",
      searchPlaceholder: "Search content in current session or task",
      searchAriaLabel: "Search history content",
      searchSubmit: "Search",
      searchClear: "Clear",
      loadMore: "Load earlier records",
      loadMoreMatches: "Load more matches",
      loading: "Loading…",
      summary: (tools: number, running: number, pending: number, errors: number) => {
        const parts = [`${tools} tool ${tools === 1 ? "call" : "calls"} loaded`];
        if (running > 0) parts.push(`${running} running`);
        if (pending > 0) parts.push(`${pending} pending approval`);
        if (errors > 0) parts.push(`${errors} issues`);
        return parts.join(" · ");
      },
    };
  }
  return {
    toolbarLabel: "执行过程阅读",
    toggleTools: "筛选与搜索会话",
    onlyErrors: "只看异常",
    jumpApproval: (count: number) => `定位待审批（${count}）`,
    latest: "回到最新",
    latestUnread: "有新内容 · 回到最新",
    expandAll: "展开全部",
    collapseAll: "收起全部",
    searchPlaceholder: "搜索当前会话或任务的内容",
    searchAriaLabel: "搜索历史内容",
    searchSubmit: "搜索内容",
    searchClear: "清除搜索",
    loadMore: "加载更早记录",
    loadMoreMatches: "加载更多匹配记录",
    loading: "正在读取…",
    summary: (tools: number, running: number, pending: number, errors: number) => {
      const parts = [`已载入 ${tools} 次工具调用`];
      if (running > 0) parts.push(`运行中 ${running}`);
      if (pending > 0) parts.push(`待审批 ${pending}`);
      if (errors > 0) parts.push(`异常 ${errors}`);
      return parts.join(" · ");
    },
  };
}

export function resourceText(locale?: WebUiLocale) {
  if (isEnglish(locale)) {
    return {
      searchPlaceholder: "Search history",
      searchAriaLabel: "Search sessions or tasks",
      listAriaLabel: "Sessions and tasks",
      recentSessions: "Recent sessions",
      recentTasks: "Recent tasks",
      loadMore: "Load more records",
      loading: "Loading…",
      emptyNoMatch: "No matching records",
      emptyConnected: "Your work will be saved here",
      emptyDisconnected: "Connect to view history",
      deleteTitle: "Delete session",
      deleteMessage: (title: string) => `Delete "${title}" and its history? This cannot be undone.`,
      deleteChanged: "The current session changed. Close and retry deletion.",
      deleteFailed: "Failed to delete.",
      deleteAriaLabel: (title: string) => `Delete session: ${title}`,
      cancel: "Cancel",
    };
  }
  return {
    searchPlaceholder: "搜索历史",
    searchAriaLabel: "搜索会话或任务",
    listAriaLabel: "会话与任务",
    recentSessions: "最近会话",
    recentTasks: "最近任务",
    loadMore: "加载更多记录",
    loading: "正在读取…",
    emptyNoMatch: "没有匹配的记录",
    emptyConnected: "你的工作会保存在这里",
    emptyDisconnected: "连接后查看历史记录",
    deleteTitle: "删除会话",
    deleteMessage: (title: string) => `确定删除“${title}”及其历史记录？此操作无法撤销。`,
    deleteChanged: "当前会话已改变，请关闭后重新选择删除操作。",
    deleteFailed: "删除失败。",
    deleteAriaLabel: (title: string) => `删除会话：${title}`,
    cancel: "取消",
  };
}

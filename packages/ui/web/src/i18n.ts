import type { WebUiBrand, WebUiLocale, WebUiMessages } from "./types.js";

/** @experimental */
export const ZH_CN_MESSAGES: Readonly<WebUiMessages> = {
  "app.defaultBrand": "May",
  "app.sessionWorkbench": "工作台",
  "app.taskWorkbench": "任务工作台",
  "app.noscript": "工作台需要启用 JavaScript。",
  "app.operationFailed": "操作失败。",
  "sidebar.close": "关闭侧边栏",
  "sidebar.toggle": "切换侧边栏",
  "sidebar.resize": "调整侧边栏宽度",
  "sidebar.new": "新建",
  "sidebar.newSession": "新建会话",
  "sidebar.newTask": "新建任务",
  "connection.connected": "已连接本地服务",
  "connection.connecting": "正在连接…",
  "connection.reconnecting": "连接中断，重连中…",
  "connection.disconnected": "连接本地服务",
  "connection.dialogTitle": "连接本地工作区",
  "connection.defaultHint": "输入启动服务时配置的控制令牌。令牌仅保存在当前页面内存中，刷新后需重新连接。",
  "connection.browserLoginHint": "在终端重新打开 Web UI，即可连接当前会话。",
  "connection.tokenLabel": "控制令牌",
  "connection.connect": "连接",
  "connection.disconnect": "断开连接",
  "connection.close": "关闭",
  "connection.connectFailed": "连接失败",
  "connection.logoutFailed": "退出失败",
  "details.toggle": "显示或隐藏详情",
  "details.panelLabel": "详情",
  "details.resize": "调整详情面板宽度",
  "details.title": "工作详情",
  "details.close": "关闭",
  "details.compactContext": "压缩上下文",
  "details.recoverTask": "核对恢复证据",
  "details.dispatchTask": "重新请求调度",
  "details.renameSession": "重命名会话",
  "details.sessionName": "会话名称",
  "details.save": "保存",
  "details.cancel": "取消",
  "transcript.ariaLabel": "对话记录",
  "notifications.approvalTitle": "{title} · 待审批",
  "command.quitLabel": "退出 {brand}",
  "command.quitConfirm": "确认关闭当前 {brand} 宿主及其 Web 服务？",
  "command.localSetting": "页面显示设置",
  "command.confirm": "确认",
  "command.cancel": "取消",
  "command.sessionChanged": "会话已改变，请重新选择操作。",
};

/** @experimental */
export const EN_MESSAGES: Readonly<WebUiMessages> = {
  "app.defaultBrand": "May",
  "app.sessionWorkbench": "Workbench",
  "app.taskWorkbench": "Task Workbench",
  "app.noscript": "JavaScript is required to run this workbench.",
  "app.operationFailed": "Operation failed.",
  "sidebar.close": "Close sidebar",
  "sidebar.toggle": "Toggle sidebar",
  "sidebar.resize": "Resize sidebar width",
  "sidebar.new": "New",
  "sidebar.newSession": "New session",
  "sidebar.newTask": "New task",
  "connection.connected": "Connected to local service",
  "connection.connecting": "Connecting…",
  "connection.reconnecting": "Connection lost, reconnecting…",
  "connection.disconnected": "Connect local service",
  "connection.dialogTitle": "Connect local workspace",
  "connection.defaultHint":
    "Enter the control token configured for this service. Tokens stay in page memory only and must be re-entered on reload.",
  "connection.browserLoginHint": "Reopen Web UI from the terminal to connect to the current session.",
  "connection.tokenLabel": "Control token",
  "connection.connect": "Connect",
  "connection.disconnect": "Disconnect",
  "connection.close": "Close",
  "connection.connectFailed": "Connection failed",
  "connection.logoutFailed": "Sign-out failed",
  "details.toggle": "Toggle details panel",
  "details.panelLabel": "Details",
  "details.resize": "Resize details panel width",
  "details.title": "Workspace details",
  "details.close": "Close",
  "details.compactContext": "Compact context",
  "details.recoverTask": "Verify recovery evidence",
  "details.dispatchTask": "Retry dispatch",
  "details.renameSession": "Rename session",
  "details.sessionName": "Session name",
  "details.save": "Save",
  "details.cancel": "Cancel",
  "transcript.ariaLabel": "Conversation transcript",
  "notifications.approvalTitle": "{title} · Approval required",
  "command.quitLabel": "Quit {brand}",
  "command.quitConfirm": "Shut down the current {brand} host and its Web server?",
  "command.localSetting": "Display setting",
  "command.confirm": "Confirm",
  "command.cancel": "Cancel",
  "command.sessionChanged": "Session changed; please choose the action again.",
};

/** @experimental */
export interface WebUiI18n {
  readonly locale: WebUiLocale;
  readonly brandName: string;
  readonly hostName: string;
  readonly messages: Readonly<WebUiMessages>;
  t<K extends keyof WebUiMessages>(key: K, params?: Readonly<Record<string, string | number>>): string;
}

/** @experimental */
export function formatMessage(template: string, params?: Readonly<Record<string, string | number>>): string {
  if (!params) return template;
  return template.replace(/\{([A-Za-z0-9_]+)\}/gu, (match, key: string) => {
    const value = params[key];
    return value === undefined ? match : String(value);
  });
}

/** @experimental */
export function resolveWebUiLocale(locale?: string): WebUiLocale {
  if (locale === "en" || locale?.toLowerCase().startsWith("en-")) return "en";
  return "zh-CN";
}

/** @experimental */
export function createWebUiI18n(options?: {
  readonly locale?: WebUiLocale;
  readonly messages?: Partial<WebUiMessages>;
  readonly brand?: WebUiBrand;
  readonly title?: string;
}): WebUiI18n {
  const locale = resolveWebUiLocale(options?.locale);
  const base = locale === "en" ? EN_MESSAGES : ZH_CN_MESSAGES;
  const messages: Readonly<WebUiMessages> = options?.messages ? { ...base, ...options.messages } : base;
  const brandName = options?.brand?.name ?? options?.title ?? messages["app.defaultBrand"];
  const hostName = options?.brand?.hostName ?? brandName;
  return {
    locale,
    brandName,
    hostName,
    messages,
    t(key, params) {
      return formatMessage(messages[key], params);
    },
  };
}

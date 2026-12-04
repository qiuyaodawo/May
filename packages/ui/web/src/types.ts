import type { WebUiAttachmentProvider, WebUiContext, WebUiExtensions, WebUiPreferenceStorage } from "./dom.js";
import type { WebUiFileSuggestionProvider } from "./file-autocomplete.js";
import type { WebUiNavigation, WebUiNavigationGroup } from "./navigation.js";
import type { NotificationCoordinatorOptions } from "./notifications-coordinator.js";

/** @experimental */
export type WebUiLocale = "zh-CN" | "en";

/** @experimental */
export interface WebUiBrand {
  readonly name?: string;
  readonly hostName?: string;
  readonly subtitle?: string;
}

/** @experimental */
export interface WebUiMessages {
  readonly "app.defaultBrand": string;
  readonly "app.sessionWorkbench": string;
  readonly "app.taskWorkbench": string;
  readonly "app.noscript": string;
  readonly "app.operationFailed": string;
  readonly "sidebar.close": string;
  readonly "sidebar.toggle": string;
  readonly "sidebar.resize": string;
  readonly "sidebar.new": string;
  readonly "sidebar.newSession": string;
  readonly "sidebar.newTask": string;
  readonly "connection.connected": string;
  readonly "connection.connecting": string;
  readonly "connection.reconnecting": string;
  readonly "connection.disconnected": string;
  readonly "connection.dialogTitle": string;
  readonly "connection.defaultHint": string;
  readonly "connection.browserLoginHint": string;
  readonly "connection.tokenLabel": string;
  readonly "connection.connect": string;
  readonly "connection.disconnect": string;
  readonly "connection.close": string;
  readonly "connection.connectFailed": string;
  readonly "connection.logoutFailed": string;
  readonly "details.toggle": string;
  readonly "details.panelLabel": string;
  readonly "details.resize": string;
  readonly "details.title": string;
  readonly "details.close": string;
  readonly "details.compactContext": string;
  readonly "details.recoverTask": string;
  readonly "details.dispatchTask": string;
  readonly "details.renameSession": string;
  readonly "details.sessionName": string;
  readonly "details.save": string;
  readonly "details.cancel": string;
  readonly "transcript.ariaLabel": string;
  readonly "notifications.approvalTitle": string;
  readonly "command.quitLabel": string;
  readonly "command.quitConfirm": string;
  readonly "command.localSetting": string;
  readonly "command.confirm": string;
  readonly "command.cancel": string;
  readonly "command.sessionChanged": string;
}

/** @experimental */
export interface WebUiAuthentication {
  readonly label: string;
  login(password: string): Promise<string>;
  logout(): Promise<void>;
}

/** @experimental */
export interface WebUiOptions {
  readonly title?: string;
  readonly kind?: "session" | "task";
  readonly locale?: WebUiLocale;
  readonly brand?: WebUiBrand;
  readonly messages?: Partial<WebUiMessages>;
  readonly extensions?: WebUiExtensions;
  readonly initialToken?: Promise<string | undefined>;
  readonly connectionHint?: string;
  readonly authentication?: WebUiAuthentication;
  readonly onNew?: (context: WebUiContext) => void | Promise<void>;
  readonly newLabel?: string;
  readonly navigation?: WebUiNavigation | readonly WebUiNavigationGroup[];
  readonly storage?: WebUiPreferenceStorage;
  readonly attachments?: WebUiAttachmentProvider;
  readonly suggestFiles?: WebUiFileSuggestionProvider;
  readonly notifications?: boolean | NotificationCoordinatorOptions;
  readonly sidebarHeader?: HTMLElement;
  readonly sidebarFooterActions?: HTMLElement;
}

/**
 * Structured workbench handle returned by `mountWebUI()`.
 * Also callable as `handle()` for backwards compatibility with `const unmount = mountWebUI(...)`.
 * @experimental
 */
export interface WorkbenchHandle {
  (): Promise<void>;
  readonly unmount: () => Promise<void>;
  toggleSidebar(): void;
  toggleDetails(): void;
  toggleTheme(): void;
  triggerNew(): void;
  getSidebarElement(): HTMLElement;
  getWorkbenchElement(): HTMLElement;
}

/** @experimental */
export interface WebUiAssetsOptions {
  readonly extensionModule?: string;
  readonly browserLogin?: boolean;
  readonly locale?: WebUiLocale;
  readonly brand?: WebUiBrand;
}

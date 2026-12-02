import type { UiClient, UiClientState } from "@sortedyuan/ui-client";
import {
  button,
  detailPanel,
  extensionContent,
  element,
  icon,
  type WebUiExtensions,
  type WebUiContext,
} from "./components.js";
export {
  approvalCard,
  detailPanel,
  transcriptBlock,
  type WebUiExtensions,
  type WebUiContext,
  type WebUiRenderer,
} from "./components.js";
export type { WebUiAttachmentProvider, WebUiPreferenceStorage } from "./dom.js";
export { changePreviewRenderer } from "./change-preview.js";
import type { WebUiAttachmentProvider, WebUiPreferenceStorage } from "./dom.js";
import { createTranscriptReader } from "./reading.js";
import { createInspector } from "./inspector.js";
import { createResourceList } from "./resource-list.js";
import { createConnectionDialog } from "./connection-dialog.js";
import { createComposer } from "./composer.js";
import { createCommandUI } from "./commands.js";
import { createWorkspaceUI } from "./workspace.js";
import { createUiTasks } from "./tasks.js";
import { createThemeController } from "./theme.js";
import { createResizeHandle } from "./resize-handle.js";
import { createDiffCommentStore } from "./diff-comments.js";
import { createSessionExportControl } from "./session-export-ui.js";
import { createNotificationCoordinator, type NotificationCoordinatorOptions } from "./notifications-coordinator.js";
import type { WebUiFileSuggestionProvider } from "./file-autocomplete.js";
export { createWorkspaceUI, type WorkspaceUiOptions } from "./workspace.js";
import {
  createNavigation,
  type WebUiNavigation,
  type WebUiNavigationGroup,
  type WebUiNavigationItem,
  type WebUiNavigationLifecycle,
} from "./navigation.js";
export type {
  WebUiNavigationItem,
  WebUiNavigationGroup,
  WebUiNavigation,
  WebUiNavigationLifecycle,
} from "./navigation.js";
export { createNavigation } from "./navigation.js";
export { markdown, type MarkdownOptions } from "./markdown.js";
export { healStreamingMarkdown } from "./markdown-heal.js";
export {
  appendHighlightedCode,
  detectLanguageFromPath,
  tokenizeCode,
  type SyntaxToken,
  type SyntaxTokenKind,
} from "./syntax-highlight.js";
export {
  EXPLORATION_TOOL_NAMES,
  formatExplorationGroupSummary,
  groupExplorationBlocks,
  isExplorationToolBlock,
  type TranscriptRenderUnit,
} from "./tool-group.js";
export {
  createDiffCommentStore,
  createQuoteCommentEditor,
  formatDiffCommentLocation,
  formatDiffCommentsForPrompt,
  type DiffCommentStore,
  type DiffLineComment,
  type QuoteCommentEditorOptions,
} from "./diff-comments.js";
export {
  createFileAutocomplete,
  extractFileMentionQuery,
  type WebUiFileSuggestion,
  type WebUiFileSuggestionProvider,
} from "./file-autocomplete.js";
export { COMPOSER_ATTACH_IMAGES_EVENT, MAX_COMPOSER_IMAGES, MAX_COMPOSER_IMAGE_BYTES } from "./composer-images.js";
export {
  createSessionExportControl,
  exportSessionToMarkdown,
  exportSessionToSanitizedJson,
  sanitizeExportText,
  triggerBrowserDownload,
} from "./session-export-ui.js";
export {
  createNotificationCoordinator,
  type CoordinatorNotification,
  type NotificationCoordinator,
  type NotificationCoordinatorOptions,
} from "./notifications-coordinator.js";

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
 * Optional shell. Products can instead compose the exported components with UiClient.
 * @experimental
 */
export function mountWebUI(root: HTMLElement, client: UiClient, options: WebUiOptions = {}): () => Promise<void> {
  if (options.authentication && options.initialToken !== undefined)
    throw new Error("authentication and initialToken cannot be combined");

  let state: UiClientState = client.state;
  let localError: string | null = null;
  const errorBox = element("div", "error-banner");
  errorBox.hidden = true;
  errorBox.setAttribute("role", "alert");
  const showError = (error: unknown) => {
    localError = error instanceof Error ? error.message : "操作失败。";
    errorBox.textContent = localError;
    errorBox.hidden = false;
  };
  const tasks = createUiTasks(showError);
  const act = (name: string, args: Record<string, string> = {}) => {
    tasks.run(client.command(name, args));
  };
  const pending = () => state.busy || state.selecting;
  const has = (name: string) => state.snapshot?.commands.includes(name) ?? false;

  const currentContext = (): WebUiContext => ({
    state,
    command: client.command.bind(client),
    readMedia: client.readMedia.bind(client),
  });

  const shell = element("div", `workbench${options.sidebarHeader ? " has-custom-sidebar-header" : ""}`);
  const sidebar = element("aside", "sidebar");
  sidebar.id = "may-sidebar";
  const brand = element("div", "brand");
  const brandName = options.sidebarHeader ? null : element("span", "brand-name", options.title ?? "May");
  if (options.sidebarHeader) brand.append(options.sidebarHeader);
  else brand.append(brandName!);
  const closeSidebar = button("", () => hideSidebar(), "icon-button sidebar-close");
  closeSidebar.setAttribute("aria-label", "关闭侧边栏");
  closeSidebar.append(icon("close"));
  brand.append(closeSidebar);

  const newButton = button(
    "",
    () => {
      if (options.onNew) {
        try {
          const result = options.onNew(currentContext());
          if (result && typeof (result as Promise<void>).then === "function") {
            tasks.run(result as Promise<void>);
          }
        } catch (error) {
          showError(error);
        }
      } else if (state.snapshot?.product.resourceKind === "session") {
        act("session.new");
      } else {
        tasks.run(client.select().then(() => composer.textarea.focus()));
      }
      hideSidebar();
    },
    "new-button",
  );
  newButton.append(icon("plus"), element("span", "", options.newLabel ?? "新建"));
  const resources = createResourceList(client, root, tasks, {
    getState: () => state,
    pending,
    has,
    hideSidebar,
    onDeleted: (id) => composer.forget(id),
  });
  const navComponent = options.navigation
    ? createNavigation(options.navigation, currentContext, hideSidebar, showError)
    : undefined;
  const theme = createThemeController(options.storage);
  const footer = element("div", "sidebar-footer");
  const connectionButton = button("连接本地服务", () => dialog.showModal(), "connection-button");
  const connectionDot = element("span", "connection-dot");
  connectionButton.prepend(connectionDot);
  const footerRight = element("div", "sidebar-footer-right");
  footerRight.append(theme.controls);
  if (options.sidebarFooterActions) footerRight.append(options.sidebarFooterActions);
  footer.append(connectionButton, footerRight);
  sidebar.append(
    brand,
    newButton,
    resources.searchLabel,
    resources.title,
    resources.list,
    resources.more,
    resources.info,
    ...(navComponent ? [navComponent.root] : []),
    footer,
  );
  const sidebarResizer = createResizeHandle({
    target: shell,
    cssVar: "--sidebar-w",
    side: "right",
    min: 200,
    max: 340,
    initial: 248,
    label: "调整侧边栏宽度",
    storageKey: "may.ui.sidebarWidth.v1",
    ...(options.storage ? { storage: options.storage } : {}),
  });
  sidebar.append(sidebarResizer.element);

  const backdrop = element("div", "mobile-backdrop");
  backdrop.setAttribute("aria-hidden", "true");
  backdrop.hidden = true;
  backdrop.addEventListener("click", () => {
    hideSidebar();
    hideDetails();
  });

  const main = element("main", "main");
  const header = element("header", "topbar");
  const mobileQuery = matchMedia("(max-width: 760px)");
  const toggle = button(
    "",
    () => {
      const mobile = mobileQuery.matches;
      const isOpening = mobile
        ? !shell.classList.contains("sidebar-open")
        : shell.classList.contains("sidebar-collapsed");
      shell.classList.toggle(mobile ? "sidebar-open" : "sidebar-collapsed");
      syncSidebar();
      if (isOpening) {
        const candidates = sidebar.querySelectorAll<HTMLElement>(
          "button:not([disabled]), [tabindex='0']:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])",
        );
        const focusTarget =
          Array.from(candidates).find((el) => !el.closest("[hidden]") && el.offsetParent !== null) ?? candidates[0];
        focusTarget?.focus();
      }
    },
    "icon-button",
  );
  toggle.append(icon("menu"));
  toggle.setAttribute("aria-label", "切换侧边栏");
  toggle.setAttribute("aria-controls", sidebar.id);
  function syncSidebar(): void {
    const mobile = mobileQuery.matches;
    const isSidebarOpen = mobile
      ? shell.classList.contains("sidebar-open")
      : !shell.classList.contains("sidebar-collapsed");
    toggle.setAttribute("aria-expanded", String(isSidebarOpen));
    sidebar.inert = !isSidebarOpen;
    if (isSidebarOpen) {
      sidebar.removeAttribute("aria-hidden");
    } else {
      sidebar.setAttribute("aria-hidden", "true");
    }
    syncBackdrop();
  }
  function hideSidebar(): void {
    const hadFocus = sidebar.contains(document.activeElement);
    shell.classList.remove("sidebar-open");
    syncSidebar();
    if (hadFocus || (mobileQuery.matches && sidebar.contains(document.activeElement))) toggle.focus();
  }
  function syncBackdrop(): void {
    const mobile = mobileQuery.matches;
    const active = mobile && (shell.classList.contains("sidebar-open") || shell.classList.contains("details-open"));
    backdrop.hidden = !active;
  }
  const onMobileChange = () => {
    syncSidebar();
    syncDetails();
  };
  mobileQuery.addEventListener("change", onMobileChange);
  const productName = element("span", "product-name", options.title ?? "May");
  const headerLeft = element("div", "header-left");
  const badges = element("div", "status-badges");
  badges.setAttribute("role", "status");
  const reviewComments = createDiffCommentStore();
  const versionUI = createWorkspaceUI(client, {
    onAddReviewComment: (comment) => {
      reviewComments.add(comment);
      composer.textarea.focus();
    },
  });
  const title = element("span", "current-title");
  headerLeft.append(toggle, productName, title, versionUI.status, badges);
  const detailButton = button(
    "",
    () => {
      const isOpening = !shell.classList.contains("details-open");
      shell.classList.toggle("details-open");
      syncDetails();
      if (isOpening) {
        const focusTarget = details.querySelector<HTMLElement>("button, [tabindex='0'], input, select, textarea");
        focusTarget?.focus();
      }
    },
    "icon-button",
  );
  detailButton.append(icon("panel"));
  detailButton.setAttribute("aria-label", "显示或隐藏详情");
  detailButton.setAttribute("aria-expanded", "false");
  const sessionExport = createSessionExportControl(() => ({
    snapshot: state.snapshot,
    blocks: reader.getLoadedBlocks(),
  }));
  const headerRight = element("div", "header-right");
  headerRight.append(versionUI.actions, sessionExport.root, detailButton);
  header.append(headerLeft, headerRight);
  const scroll = element("div", "conversation-scroll");
  const welcome = element("section", "welcome");
  const welcomeHeading = element("h1", "welcome-heading", options.title ?? "May");
  const welcomeText = element("p");
  const suggestions = element("div", "suggestions");
  welcome.append(welcomeHeading, welcomeText, suggestions);
  const messages = element("div", "messages");
  messages.setAttribute("aria-label", "对话记录");
  const approvals = element("div", "approvals");
  scroll.append(welcome, messages, approvals);

  const composer = createComposer(client, tasks, {
    getState: () => state,
    pending,
    has,
    act,
    submit: (text) => commandUI.submit(text),
    reviewComments,
    onJumpToReviewComment: (comment) => versionUI.jumpToReviewComment(comment),
    ...(options.attachments ? { attachments: options.attachments } : {}),
    ...(options.suggestFiles ? { suggestFiles: options.suggestFiles } : {}),
  });
  const notificationCoordinator =
    options.notifications === false
      ? undefined
      : createNotificationCoordinator(
          typeof options.notifications === "object"
            ? { ...(options.storage ? { storage: options.storage } : {}), ...options.notifications }
            : options.storage
              ? { storage: options.storage }
              : {},
        );
  const seenInteractionIds = new Set<string>();
  main.append(header, errorBox, scroll, composer.area);
  const details = element("aside", "details-panel");
  details.setAttribute("aria-label", "详情");
  details.inert = true;
  details.setAttribute("aria-hidden", "true");
  const detailsResizer = createResizeHandle({
    target: shell,
    cssVar: "--details-w",
    side: "left",
    min: 300,
    max: 560,
    initial: 380,
    label: "调整详情面板宽度",
    storageKey: "may.ui.detailsWidth.v1",
    ...(options.storage ? { storage: options.storage } : {}),
  });
  details.append(detailsResizer.element);
  function syncDetails(): void {
    const isDetailsOpen = shell.classList.contains("details-open");
    detailButton.setAttribute("aria-expanded", String(isDetailsOpen));
    details.inert = !isDetailsOpen;
    if (isDetailsOpen) details.removeAttribute("aria-hidden");
    else details.setAttribute("aria-hidden", "true");
    syncBackdrop();
  }
  function hideDetails(): void {
    const hadFocus = details.contains(document.activeElement);
    shell.classList.remove("details-open");
    syncDetails();
    if (hadFocus) detailButton.focus();
  }
  const workspaceDetails = element("div");
  const inspector = createInspector(
    client,
    options.extensions ?? {},
    (open) => {
      workspaceDetails.hidden = open;
      if (open) {
        shell.classList.add("details-open");
        syncDetails();
      }
    },
    () => hideDetails(),
  );
  details.append(inspector.root, workspaceDetails);
  const reader = createTranscriptReader(
    client,
    { scroll, messages, approvals },
    options.extensions ?? {},
    (block) => inspector.inspect(block),
    showError,
    { fork: (point) => versionUI.fork(point), changes: (runId) => versionUI.changes(runId) },
  );
  const commandUI = createCommandUI(client, composer.textarea, (command) => {
    if (command === "/details") {
      reader.toggleDetails();
      return true;
    }
    if (command === "/thinking") {
      shell.classList.toggle("hide-reasoning");
      return true;
    }
    return false;
  });
  scroll.append(commandUI.root);
  composer.form.insertBefore(commandUI.suggestions, composer.textarea);
  main.insertBefore(reader.toolbar, scroll);
  shell.append(backdrop, sidebar, main, details);

  const dialog = createConnectionDialog(client, options, tasks);
  root.replaceChildren(shell, dialog, versionUI.dialog);

  let panelSignature = "",
    suggestionSignature = "";

  function render(next: UiClientState): void {
    state = next;
    const snapshot = state.snapshot,
      connected = state.connection === "connected";
    composer.select(snapshot?.selectedId ?? null);
    connectionButton.lastChild!.textContent = {
      connected: "已连接本地服务",
      connecting: "正在连接…",
      reconnecting: "连接中断，重连中…",
      disconnected: "连接本地服务",
    }[state.connection];
    connectionDot.className = `connection-dot ${state.connection}`;
    const displayTitle = snapshot?.product.title ?? options.title ?? "May";
    productName.textContent = displayTitle;
    if (brandName) brandName.textContent = displayTitle;
    const isTask = (snapshot?.product.resourceKind ?? options.kind) === "task";
    badges.replaceChildren(
      ...(snapshot?.badges ?? []).map((badge) =>
        element("span", `product-tag status-badge ${badge.tone === "warning" ? "warning" : "neutral"}`, badge.label),
      ),
    );
    header.classList.toggle("has-status-badges", Boolean(snapshot?.badges?.length));
    newButton.lastChild!.textContent = options.newLabel ?? (isTask ? "新建任务" : "新建会话");
    newButton.disabled = !connected || pending() || (!options.onNew && !has(isTask ? "task.submit" : "session.new"));
    const snapshotResources = snapshot?.resources ?? [];
    const snapshotMap = new Map(snapshotResources.map((r) => [r.id, r]));
    const active = snapshotMap.get(snapshot?.selectedId ?? "");
    title.textContent = active?.title ?? "";
    resources.refresh(isTask, composer.selected());
    navComponent?.update(state);
    const displayError = state.error ?? localError;
    errorBox.textContent = displayError ?? "";
    errorBox.hidden = !displayError;
    versionUI.update(state);
    sessionExport.update(Boolean(snapshot));
    inspector.update(state);
    reader.update(state);
    commandUI.update(state);
    if (notificationCoordinator && snapshot) {
      for (const interaction of snapshot.interactions) {
        if (seenInteractionIds.has(interaction.id)) continue;
        seenInteractionIds.add(interaction.id);
        notificationCoordinator
          .notifyIfBackground({
            eventId: `approval:${snapshot.hostId}:${interaction.id}`,
            title: `${displayTitle} · 待审批`,
            body: interaction.title,
          })
          .catch(() => undefined);
      }
    }
    const visibleBlocks = snapshot?.blocks ?? [];
    welcome.hidden = visibleBlocks.length > 0;
    scroll.classList.toggle("is-empty", visibleBlocks.length === 0);
    main.classList.toggle("is-empty", visibleBlocks.length === 0 && (snapshot?.interactions.length ?? 0) === 0);
    welcomeHeading.textContent = snapshot?.product.title ?? options.title ?? "May";
    welcomeText.textContent = snapshot?.product.subtitle ?? "";
    welcomeText.hidden = !welcomeText.textContent;
    const suggestionsKey = JSON.stringify(snapshot?.product.suggestions ?? []);
    if (suggestionsKey !== suggestionSignature) {
      suggestionSignature = suggestionsKey;
      suggestions.replaceChildren();
      for (const text of snapshot?.product.suggestions ?? []) {
        suggestions.append(button(text, () => composer.fill(text), "suggestion"));
      }
    }
    composer.update(isTask, connected);
    const panelsKey = JSON.stringify([snapshot?.panels, snapshot?.notice, snapshot?.commands, pending()]);
    if (panelsKey !== panelSignature) {
      panelSignature = panelsKey;
      workspaceDetails.replaceChildren();
      const detailsHeader = element("div", "details-header");
      detailsHeader.append(element("h2", "", "工作详情"), button("关闭", hideDetails, "text-button"));
      workspaceDetails.append(detailsHeader);
      for (const panel of snapshot?.panels ?? []) {
        const content =
          extensionContent(options.extensions?.panels?.[panel.id], panel, {
            state,
            command: client.command.bind(client),
          }) ?? detailPanel(panel);
        if (panel.actions?.length) {
          const actions = element("div", "detail-actions");
          for (const action of panel.actions) {
            const control = button(action.label, () => commandUI.perform(action));
            control.disabled = pending() || !has(action.command);
            actions.append(control);
          }
          content.append(actions);
        }
        workspaceDetails.append(content);
      }
      const actions = element("div", "detail-actions");
      const detailCommands: ReadonlyArray<readonly [string, string]> = [
        ["context.compact", "压缩上下文"],
        ["task.recover", "核对恢复证据"],
        ["task.dispatch", "重新请求调度"],
      ];
      for (const [command, label] of detailCommands)
        if (has(command)) {
          const action = button(label, () => act(command));
          action.disabled = pending();
          actions.append(action);
        }
      if (has("session.rename"))
        actions.append(
          button("重命名会话", () => {
            const current = title.textContent ?? "";
            const rename = element("dialog", "connect-dialog");
            const renameForm = element("form");
            const input = element("input", "token-input");
            input.value = current;
            input.maxLength = 160;
            input.required = true;
            input.setAttribute("aria-label", "会话名称");
            const renameTitleId = "rename-session-title-" + Math.random().toString(36).slice(2, 9);
            rename.setAttribute("role", "dialog");
            rename.setAttribute("aria-modal", "true");
            rename.setAttribute("aria-labelledby", renameTitleId);
            const renameHeading = element("h2", "", "重命名会话");
            renameHeading.id = renameTitleId;
            const save = element("button", "button primary", "保存");
            save.type = "submit";
            renameForm.append(
              renameHeading,
              input,
              button("取消", () => rename.close()),
              save,
            );
            rename.append(renameForm);
            root.append(rename);
            renameForm.onsubmit = (event) => {
              event.preventDefault();
              act("session.rename", { title: input.value });
              rename.close();
            };
            rename.onclose = () => rename.remove();
            rename.showModal();
          }),
        );
      workspaceDetails.append(actions);
      if (snapshot?.notice) workspaceDetails.append(element("p", "detail-note", snapshot.notice));
    }
  }
  const keyboard = (event: KeyboardEvent) => {
    if (document.querySelector("dialog[open]")) return;
    if (event.key === "Tab" && mobileQuery.matches) {
      const panel = shell.classList.contains("sidebar-open")
        ? sidebar
        : shell.classList.contains("details-open")
          ? details
          : undefined;
      if (panel) {
        const controls = Array.from(
          panel.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [tabindex]"),
        ).filter(
          (control) =>
            control.tabIndex >= 0 &&
            !control.matches(":disabled") &&
            !control.closest("[hidden], [inert]") &&
            control.getClientRects().length > 0,
        );
        const first = controls[0],
          last = controls.at(-1);
        if (
          first &&
          last &&
          (!panel.contains(document.activeElement) ||
            (event.shiftKey ? document.activeElement === first : document.activeElement === last))
        ) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      shell.classList.add("sidebar-open");
      shell.classList.remove("sidebar-collapsed");
      syncSidebar();
      resources.search.focus();
    }
    if (event.key === "Escape") {
      const activeDialog = document.querySelector("dialog[open]");
      if (!activeDialog) {
        if (localError || !errorBox.hidden) {
          localError = null;
          errorBox.hidden = true;
          errorBox.textContent = "";
        } else {
          hideSidebar();
          hideDetails();
        }
      }
    }
  };
  document.addEventListener("keydown", keyboard);
  syncSidebar();
  syncDetails();
  const unsubscribe = client.subscribe(render);
  let disposed = false;
  if (options.initialToken)
    tasks.run(
      options.initialToken
        .then((token) => {
          if (!disposed && token !== undefined) return client.connect(token);
        })
        .catch((error) => {
          if (!disposed) showError(error);
        }),
    );
  let closing: Promise<void> | undefined;
  return () =>
    (closing ??= (async () => {
      disposed = true;
      theme.dispose();
      sidebarResizer.dispose();
      detailsResizer.dispose();
      sessionExport.dispose();
      notificationCoordinator?.dispose();
      reviewComments.clear();
      composer.dispose();
      resources.dispose();
      const navigationClosed = navComponent?.dispose();
      const versionsClosed = versionUI.dispose();
      commandUI.dispose();
      const readerClosed = reader.dispose();
      const inspectorClosed = inspector.dispose();
      unsubscribe();
      const clientClosed = client.disconnect();
      document.removeEventListener("keydown", keyboard);
      mobileQuery.removeEventListener("change", onMobileChange);
      root.replaceChildren();
      const results = await Promise.allSettled([
        clientClosed,
        navigationClosed,
        versionsClosed,
        readerClosed,
        inspectorClosed,
        tasks.close(),
      ]);
      const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason as unknown);
      if (errors.length) throw new AggregateError(errors, "Web UI shutdown failed");
    })());
}

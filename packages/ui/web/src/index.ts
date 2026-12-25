import type { UiClient, UiClientState } from "@sortedyuan/ui-client";
import { button, element, icon, type WebUiContext } from "./components.js";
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
export { createWorkspaceUI, type WorkspaceUiOptions } from "./workspace.js";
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
  appendLazyHighlightedCode,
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
export {
  createSignal,
  createStore,
  shallowEqualArray,
  shallowEqualRecord,
  type Signal,
  type Store,
  type SubscribeOptions,
} from "./store.js";
export {
  createWebUiI18n,
  EN_MESSAGES,
  formatMessage,
  resolveWebUiLocale,
  ZH_CN_MESSAGES,
  type WebUiI18n,
} from "./i18n.js";
export {
  createErrorBanner,
  createFormField,
  createModalDialog,
  createStatusPill,
  type ErrorBannerHandle,
  type FormFieldHandle,
  type FormFieldOptions,
  type ModalDialogHandle,
  type ModalDialogOptions,
  type StatusPillTone,
} from "./primitives/index.js";
export {
  computeReadingStats,
  computeScrollFollowState,
  computeTranscriptWindow,
  dedupeBlocks,
  DEFAULT_TRANSCRIPT_WINDOW_SIZE,
  groupBlocksByRun,
  isExceptionalBlock,
  type ReadingSummaryStats,
  type RunBlockGroup,
  type ScrollFollowState,
  type ScrollMetrics,
  type TranscriptWindowSlice,
} from "./reading-model.js";
export { filterLocalCommandCompletions, isQuitSlashCommand, validateMcpHttpsUrl } from "./command-filter.js";
export {
  computeDiffCommentTarget,
  pairSplitRows,
  parsePatchRows,
  resolveRowLine,
  summarizeDiffFiles,
  type DiffCommentTarget,
  type ParsedPatchRow,
  type SplitPatchRow,
} from "./diff-model.js";
export type {
  WebUiAssetsOptions,
  WebUiAuthentication,
  WebUiBrand,
  WebUiLocale,
  WebUiMessages,
  WebUiOptions,
  WorkbenchHandle,
} from "./types.js";

import { createCommandUI } from "./commands.js";
import { createComposer } from "./composer.js";
import { createConnectionDialog } from "./connection-dialog.js";
import { createDiffCommentStore } from "./diff-comments.js";
import { createWebUiI18n } from "./i18n.js";
import { createInspector } from "./inspector.js";
import { createNavigation } from "./navigation.js";
import { createNotificationCoordinator } from "./notifications-coordinator.js";
import { createErrorBanner } from "./primitives/index.js";
import { createTranscriptReader } from "./reading.js";
import { createResourceList } from "./resource-list.js";
import { createSessionExportControl } from "./session-export-ui.js";
import { createStore, shallowEqualArray } from "./store.js";
import { createUiTasks } from "./tasks.js";
import { createThemeController } from "./theme.js";
import type { WebUiOptions, WorkbenchHandle } from "./types.js";
import { mountWorkspaceDetails } from "./workbench-details.js";
import { createWorkbenchShell } from "./workbench-shell.js";
import { createWorkspaceUI } from "./workspace.js";

/**
 * Optional shell. Products can instead compose the exported components with UiClient.
 * @experimental
 */
export function mountWebUI(root: HTMLElement, client: UiClient, options: WebUiOptions = {}): WorkbenchHandle {
  if (options.authentication && options.initialToken !== undefined) {
    throw new Error("authentication and initialToken cannot be combined");
  }

  const i18n = createWebUiI18n({
    ...(options.locale ? { locale: options.locale } : {}),
    ...(options.messages ? { messages: options.messages } : {}),
    ...(options.brand ? { brand: options.brand } : {}),
    ...(options.title ? { title: options.title } : {}),
  });

  const controller = new AbortController();
  const stateStore = createStore<UiClientState>(client.state);
  const errorBanner = createErrorBanner();
  const showError = (error: unknown) => errorBanner.show(error, i18n.t("app.operationFailed"));
  const tasks = createUiTasks(showError);

  const getState = () => stateStore.get();
  const pending = () => {
    const current = getState();
    return current.busy || current.selecting;
  };
  const has = (name: string) => getState().snapshot?.commands.includes(name) ?? false;
  const act = (name: string, args: Record<string, string> = {}) => {
    tasks.run(client.command(name, args));
  };
  const currentContext = (): WebUiContext => ({
    state: getState(),
    command: client.command.bind(client),
    readMedia: client.readMedia.bind(client),
  });

  const theme = createThemeController(options.storage, i18n.locale);
  const dialog = createConnectionDialog(client, options, tasks, i18n, controller.signal);

  const triggerNew = () => {
    if (shellView.newButton.disabled) return;
    if (options.onNew) {
      try {
        const result = options.onNew(currentContext());
        if (result && typeof (result as Promise<void>).then === "function") {
          tasks.run(result as Promise<void>);
        }
      } catch (error) {
        showError(error);
      }
    } else if (getState().snapshot?.product.resourceKind === "session") {
      act("session.new");
    } else {
      tasks.run(client.select().then(() => composer.textarea.focus()));
    }
    shellView.hideSidebar();
  };

  const shellView = createWorkbenchShell({
    options,
    i18n,
    errorBanner,
    themeControls: theme.controls,
    onNewClick: triggerNew,
    onOpenConnection: () => dialog.showModal(),
    onFocusSearch: () => resources.search.focus(),
    signal: controller.signal,
  });

  const resources = createResourceList(client, root, tasks, {
    getState,
    pending,
    has,
    hideSidebar: () => shellView.hideSidebar(),
    onDeleted: (id) => composer.forget(id),
    locale: i18n.locale,
  });

  const navComponent = options.navigation
    ? createNavigation(options.navigation, currentContext, () => shellView.hideSidebar(), showError)
    : undefined;

  shellView.sidebar.insertBefore(
    (() => {
      const fragment = document.createDocumentFragment();
      fragment.append(
        resources.searchLabel,
        resources.title,
        resources.list,
        resources.more,
        resources.info,
        ...(navComponent ? [navComponent.root] : []),
        shellView.footer,
      );
      return fragment;
    })(),
    shellView.sidebar.lastElementChild,
  );

  const reviewComments = createDiffCommentStore();
  const versionUI = createWorkspaceUI(client, {
    onAddReviewComment: (comment) => {
      reviewComments.add(comment);
      composer.textarea.focus();
    },
  });
  shellView.headerLeft.append(versionUI.status, shellView.badges);

  const sessionExport = createSessionExportControl(() => ({
    snapshot: getState().snapshot,
    blocks: reader.getLoadedBlocks(),
  }));
  shellView.headerRight.append(versionUI.actions, shellView.detailButton);

  const composer = createComposer(client, tasks, {
    getState,
    pending,
    has,
    act,
    submit: (text) => commandUI.submit(text),
    reviewComments,
    onJumpToReviewComment: (comment) => versionUI.jumpToReviewComment(comment),
    locale: i18n.locale,
    ...(options.attachments ? { attachments: options.attachments } : {}),
    ...(options.suggestFiles ? { suggestFiles: options.suggestFiles } : {}),
  });
  shellView.main.append(composer.area);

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

  const workspaceDetails = element("div");
  const inspector = createInspector(
    client,
    options.extensions ?? {},
    (open) => {
      workspaceDetails.hidden = open;
      if (open) shellView.openDetails();
    },
    () => shellView.hideDetails(),
  );
  shellView.details.append(inspector.root, workspaceDetails);

  const reader = createTranscriptReader(
    client,
    { scroll: shellView.scroll, messages: shellView.messages, approvals: shellView.approvals },
    options.extensions ?? {},
    (block) => inspector.inspect(block),
    showError,
    { fork: (point) => versionUI.fork(point), changes: (runId) => versionUI.changes(runId) },
    i18n.locale,
  );

  const commandUI = createCommandUI(
    client,
    composer.textarea,
    (command) => {
      if (command === "/details") {
        reader.toggleDetails();
        return true;
      }
      if (command === "/thinking") {
        shellView.shell.classList.toggle("hide-reasoning");
        return true;
      }
      return false;
    },
    { i18n },
  );

  shellView.scroll.append(commandUI.root);
  composer.form.insertBefore(commandUI.suggestions, composer.textarea);
  shellView.headerRight.insertBefore(reader.toggleButton, shellView.detailButton);
  shellView.main.insertBefore(reader.toolbar, shellView.scroll);
  root.replaceChildren(shellView.shell, dialog, versionUI.dialog);

  stateStore.select(
    (state) => state.snapshot?.product.suggestions ?? [],
    (nextSuggestions) => {
      shellView.suggestions.replaceChildren();
      for (const text of nextSuggestions) {
        shellView.suggestions.append(button(text, () => composer.fill(text), "suggestion"));
      }
    },
    { equals: shallowEqualArray, signal: controller.signal, immediate: true },
  );

  mountWorkspaceDetails({
    client,
    store: stateStore,
    root,
    container: workspaceDetails,
    i18n,
    ...(options.extensions ? { extensions: options.extensions } : {}),
    getTitle: () => shellView.title.textContent ?? "",
    titleElement: shellView.title,
    headerAction: sessionExport.root,
    hideDetails: () => shellView.hideDetails(),
    act,
    perform: (action) => commandUI.perform(action),
    signal: controller.signal,
  });

  const connectionLabels: Readonly<Record<UiClientState["connection"], string>> = {
    connected: i18n.t("connection.connected"),
    connecting: i18n.t("connection.connecting"),
    reconnecting: i18n.t("connection.reconnecting"),
    disconnected: i18n.t("connection.disconnected"),
  };

  function render(next: UiClientState): void {
    stateStore.set(next);
    const snapshot = next.snapshot;
    const connected = next.connection === "connected";
    composer.select(snapshot?.selectedId ?? null);

    shellView.connectionLabel.textContent = connectionLabels[next.connection];
    shellView.connectionDot.className = `connection-dot ${next.connection}`;

    const displayTitle = snapshot?.product.title ?? i18n.brandName;
    shellView.productName.textContent = displayTitle;
    if (shellView.brandName) shellView.brandName.textContent = displayTitle;

    const isTask = (snapshot?.product.resourceKind ?? options.kind) === "task";
    shellView.badges.replaceChildren(
      ...(snapshot?.badges ?? []).map((badge) =>
        element("span", `product-tag status-badge ${badge.tone === "warning" ? "warning" : "neutral"}`, badge.label),
      ),
    );
    shellView.header.classList.toggle("has-status-badges", Boolean(snapshot?.badges?.length));

    shellView.newButtonLabel.textContent =
      options.newLabel ?? (isTask ? i18n.t("sidebar.newTask") : i18n.t("sidebar.newSession"));
    shellView.newButton.disabled =
      !connected || pending() || (!options.onNew && !has(isTask ? "task.submit" : "session.new"));

    const active = snapshot?.resources.find((item) => item.id === snapshot.selectedId);
    shellView.title.textContent = active?.title ?? "";
    resources.refresh(isTask, composer.selected());
    navComponent?.update(next);
    errorBanner.sync(next.error);
    versionUI.update(next);
    sessionExport.update(Boolean(snapshot));
    inspector.update(next);
    reader.update(next);
    commandUI.update(next);

    if (notificationCoordinator && snapshot) {
      for (const interaction of snapshot.interactions) {
        if (seenInteractionIds.has(interaction.id)) continue;
        seenInteractionIds.add(interaction.id);
        notificationCoordinator
          .notifyIfBackground({
            eventId: `approval:${snapshot.hostId}:${interaction.id}`,
            title: i18n.t("notifications.approvalTitle", { title: displayTitle }),
            body: interaction.title,
          })
          .catch(() => undefined);
      }
    }

    const visibleBlocks = snapshot?.blocks ?? [];
    shellView.welcome.hidden = visibleBlocks.length > 0;
    shellView.scroll.classList.toggle("is-empty", visibleBlocks.length === 0);
    shellView.main.classList.toggle(
      "is-empty",
      visibleBlocks.length === 0 && (snapshot?.interactions.length ?? 0) === 0,
    );
    const welcomeTitle = options.brand?.name && options.brand.name !== displayTitle ? options.brand.name : displayTitle;
    shellView.welcomeHeading.textContent = welcomeTitle;
    const rawSubtitle = snapshot?.product.subtitle ?? options.brand?.subtitle ?? "";
    shellView.welcomeText.textContent =
      rawSubtitle ||
      (i18n.locale === "en"
        ? "Describe a task, question, or type / command to start."
        : "描述要处理的任务、问题，或输入 / 命令开始");
    shellView.welcomeText.hidden = false;
    const branch = snapshot?.workspace?.branch;
    if (branch) {
      const pill = element("span", "welcome-branch-pill");
      pill.append(icon("branch"), element("span", "", branch));
      shellView.welcomeMeta.replaceChildren(pill);
      shellView.welcomeMeta.hidden = false;
    } else {
      shellView.welcomeMeta.replaceChildren();
      shellView.welcomeMeta.hidden = true;
    }
    composer.update(isTask, connected);
  }

  shellView.syncLayout();
  const unsubscribe = client.subscribe(render);

  let disposed = false;
  if (options.initialToken) {
    tasks.run(
      options.initialToken
        .then((token) => {
          if (!disposed && token !== undefined) return client.connect(token);
          return undefined;
        })
        .catch((error) => {
          if (!disposed) showError(error);
        }),
    );
  }

  let closing: Promise<void> | undefined;
  const unmount = (): Promise<void> =>
    (closing ??= (async () => {
      disposed = true;
      controller.abort();
      theme.dispose();
      shellView.dispose();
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

  return Object.assign(unmount, {
    unmount,
    toggleSidebar: () => shellView.toggleSidebar(),
    toggleDetails: () => shellView.toggleDetails(),
    toggleTheme: () => theme.toggle(),
    triggerNew,
    getSidebarElement: () => shellView.sidebar,
    getWorkbenchElement: () => shellView.shell,
  });
}

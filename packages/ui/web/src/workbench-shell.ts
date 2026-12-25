import { button, element, icon } from "./components.js";
import type { WebUiI18n } from "./i18n.js";
import type { ErrorBannerHandle } from "./primitives/index.js";
import { createResizeHandle } from "./resize-handle.js";
import type { WebUiOptions } from "./types.js";

export interface WorkbenchShellOptions {
  readonly options: WebUiOptions;
  readonly i18n: WebUiI18n;
  readonly errorBanner: ErrorBannerHandle;
  readonly themeControls: HTMLElement;
  readonly onNewClick: () => void;
  readonly onOpenConnection: () => void;
  readonly onFocusSearch: () => void;
  readonly signal: AbortSignal;
}

export interface WorkbenchShell {
  readonly shell: HTMLDivElement;
  readonly sidebar: HTMLElement;
  readonly brandName: HTMLSpanElement | null;
  readonly newButton: HTMLButtonElement;
  readonly newButtonLabel: HTMLSpanElement;
  readonly connectionButton: HTMLButtonElement;
  readonly connectionLabel: HTMLSpanElement;
  readonly connectionDot: HTMLSpanElement;
  readonly footer: HTMLDivElement;
  readonly main: HTMLElement;
  readonly header: HTMLElement;
  readonly headerLeft: HTMLDivElement;
  readonly headerRight: HTMLDivElement;
  readonly productName: HTMLSpanElement;
  readonly title: HTMLSpanElement;
  readonly badges: HTMLDivElement;
  readonly detailButton: HTMLButtonElement;
  readonly scroll: HTMLDivElement;
  readonly welcome: HTMLElement;
  readonly welcomeHeading: HTMLHeadingElement;
  readonly welcomeText: HTMLParagraphElement;
  readonly welcomeMeta: HTMLDivElement;
  readonly suggestions: HTMLDivElement;
  readonly messages: HTMLDivElement;
  readonly approvals: HTMLDivElement;
  readonly details: HTMLElement;
  toggleSidebar(): void;
  hideSidebar(): void;
  toggleDetails(): void;
  openDetails(): void;
  hideDetails(): void;
  syncLayout(): void;
  dispose(): void;
}

function findFocusableControls(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [tabindex]")).filter(
    (control) =>
      control.tabIndex >= 0 &&
      !control.matches(":disabled") &&
      !control.closest("[hidden], [inert]") &&
      control.getClientRects().length > 0,
  );
}

export function createWorkbenchShell(config: WorkbenchShellOptions): WorkbenchShell {
  const { options, i18n, errorBanner, themeControls, onNewClick, onOpenConnection, onFocusSearch, signal } = config;
  const mobileQuery = matchMedia("(max-width: 760px)");

  const shell = element("div", `workbench${options.sidebarHeader ? " has-custom-sidebar-header" : ""}`);
  const sidebar = element("aside", "sidebar");
  sidebar.id = "may-sidebar";

  const brand = element("div", "brand");
  const brandName = options.sidebarHeader ? null : element("span", "brand-name", i18n.brandName);
  if (options.sidebarHeader) brand.append(options.sidebarHeader);
  else if (brandName) brand.append(brandName);

  const closeSidebar = button("", () => hideSidebar(), "icon-button sidebar-close");
  closeSidebar.setAttribute("aria-label", i18n.t("sidebar.close"));
  closeSidebar.append(icon("close"));
  brand.append(closeSidebar);

  const newButton = button("", onNewClick, "new-button");
  const newButtonLabel = element("span", "", options.newLabel ?? i18n.t("sidebar.new"));
  const isMac =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const newShortcut = element("span", "new-shortcut", isMac ? "⌘N" : "Ctrl N");
  newShortcut.setAttribute("aria-hidden", "true");
  newButton.append(icon("plus"), newButtonLabel, newShortcut);

  const footer = element("div", "sidebar-footer");
  const connectionButton = button("", onOpenConnection, "connection-button");
  const connectionDot = element("span", "connection-dot");
  const connectionLabel = element("span", "", i18n.t("connection.disconnected"));
  connectionButton.append(connectionDot, connectionLabel);
  const footerRight = element("div", "sidebar-footer-right");
  footerRight.append(themeControls);
  if (options.sidebarFooterActions) footerRight.append(options.sidebarFooterActions);
  footer.append(connectionButton, footerRight);
  sidebar.append(brand, newButton);

  const sidebarResizer = createResizeHandle({
    target: shell,
    cssVar: "--sidebar-w",
    side: "right",
    min: 200,
    max: 340,
    initial: 248,
    label: i18n.t("sidebar.resize"),
    storageKey: "may.ui.sidebarWidth.v1",
    ...(options.storage ? { storage: options.storage } : {}),
  });

  const backdrop = element("div", "mobile-backdrop");
  backdrop.setAttribute("aria-hidden", "true");
  backdrop.hidden = true;
  backdrop.addEventListener(
    "click",
    () => {
      hideSidebar();
      hideDetails();
    },
    { signal },
  );

  const main = element("main", "main");
  const header = element("header", "topbar");
  const toggleSidebar = () => {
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
  };

  const toggleButton = button("", toggleSidebar, "icon-button sidebar-toggle");
  toggleButton.append(icon("panelLeft"));
  toggleButton.setAttribute("aria-label", i18n.t("sidebar.toggle"));
  toggleButton.setAttribute("aria-controls", sidebar.id);

  const syncBackdrop = () => {
    const mobile = mobileQuery.matches;
    const active = mobile && (shell.classList.contains("sidebar-open") || shell.classList.contains("details-open"));
    backdrop.hidden = !active;
  };

  const syncSidebar = () => {
    const mobile = mobileQuery.matches;
    const isSidebarOpen = mobile
      ? shell.classList.contains("sidebar-open")
      : !shell.classList.contains("sidebar-collapsed");
    toggleButton.setAttribute("aria-expanded", String(isSidebarOpen));
    sidebar.inert = !isSidebarOpen;
    if (isSidebarOpen) sidebar.removeAttribute("aria-hidden");
    else sidebar.setAttribute("aria-hidden", "true");
    syncBackdrop();
  };

  const hideSidebar = () => {
    const hadFocus = sidebar.contains(document.activeElement);
    shell.classList.remove("sidebar-open");
    syncSidebar();
    if (hadFocus || (mobileQuery.matches && sidebar.contains(document.activeElement))) toggleButton.focus();
  };

  const details = element("aside", "details-panel");
  details.setAttribute("aria-label", i18n.t("details.panelLabel"));
  details.inert = true;
  details.setAttribute("aria-hidden", "true");
  const detailsResizer = createResizeHandle({
    target: shell,
    cssVar: "--details-w",
    side: "left",
    min: 300,
    max: 560,
    initial: 380,
    label: i18n.t("details.resize"),
    storageKey: "may.ui.detailsWidth.v1",
    ...(options.storage ? { storage: options.storage } : {}),
  });
  details.append(detailsResizer.element);

  const toggleDetails = () => {
    const isOpening = !shell.classList.contains("details-open");
    shell.classList.toggle("details-open");
    syncDetails();
    if (isOpening) {
      const focusTarget = details.querySelector<HTMLElement>("button, [tabindex='0'], input, select, textarea");
      focusTarget?.focus();
    }
  };

  const detailButton = button("", toggleDetails, "icon-button");
  detailButton.append(icon("panel"));
  detailButton.setAttribute("aria-label", i18n.t("details.toggle"));
  detailButton.setAttribute("aria-expanded", "false");

  const syncDetails = () => {
    const isDetailsOpen = shell.classList.contains("details-open");
    detailButton.setAttribute("aria-expanded", String(isDetailsOpen));
    details.inert = !isDetailsOpen;
    if (isDetailsOpen) details.removeAttribute("aria-hidden");
    else details.setAttribute("aria-hidden", "true");
    syncBackdrop();
  };

  const openDetails = () => {
    shell.classList.add("details-open");
    syncDetails();
  };

  const hideDetails = () => {
    const hadFocus = details.contains(document.activeElement);
    shell.classList.remove("details-open");
    syncDetails();
    if (hadFocus) detailButton.focus();
  };

  const productName = element("span", "product-name", i18n.brandName);
  const headerLeft = element("div", "header-left");
  const badges = element("div", "status-badges");
  badges.setAttribute("role", "status");
  const title = element("span", "current-title");
  headerLeft.append(toggleButton, productName, title);

  const headerRight = element("div", "header-right");
  header.append(headerLeft, headerRight);

  const scroll = element("div", "conversation-scroll");
  const welcome = element("section", "welcome");
  const welcomeMark = element("div", "welcome-mark");
  welcomeMark.setAttribute("aria-hidden", "true");
  welcomeMark.append(icon("terminal"));
  const welcomeHeading = element("h1", "welcome-heading", i18n.brandName);
  const welcomeText = element("p", "welcome-sub");
  const welcomeMeta = element("div", "welcome-meta");
  welcomeMeta.hidden = true;
  const suggestions = element("div", "suggestions");
  welcome.append(welcomeMark, welcomeHeading, welcomeText, welcomeMeta, suggestions);
  const messages = element("div", "messages");
  messages.setAttribute("aria-label", i18n.t("transcript.ariaLabel"));
  const approvals = element("div", "approvals");
  scroll.append(welcome, messages, approvals);
  main.append(header, errorBanner.element, scroll);

  mobileQuery.addEventListener(
    "change",
    () => {
      syncSidebar();
      syncDetails();
    },
    { signal },
  );

  document.addEventListener(
    "keydown",
    (event) => {
      if (document.querySelector("dialog[open]")) return;
      if (event.key === "Tab" && mobileQuery.matches) {
        const panel = shell.classList.contains("sidebar-open")
          ? sidebar
          : shell.classList.contains("details-open")
            ? details
            : undefined;
        if (panel) {
          const controls = findFocusableControls(panel);
          const first = controls[0];
          const last = controls.at(-1);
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
        onFocusSearch();
      }
      if (event.key === "Escape") {
        if (errorBanner.localMessage() || errorBanner.isVisible()) {
          errorBanner.clear();
        } else {
          hideSidebar();
          hideDetails();
        }
      }
    },
    { signal },
  );

  shell.append(backdrop, sidebar, main, details);
  sidebar.append(sidebarResizer.element);

  return {
    shell,
    sidebar,
    brandName,
    newButton,
    newButtonLabel,
    connectionButton,
    connectionLabel,
    connectionDot,
    footer,
    main,
    header,
    headerLeft,
    headerRight,
    productName,
    title,
    badges,
    detailButton,
    scroll,
    welcome,
    welcomeHeading,
    welcomeText,
    welcomeMeta,
    suggestions,
    messages,
    approvals,
    details,
    toggleSidebar,
    hideSidebar,
    toggleDetails,
    openDetails,
    hideDetails,
    syncLayout() {
      syncSidebar();
      syncDetails();
    },
    dispose() {
      sidebarResizer.dispose();
      detailsResizer.dispose();
    },
  };
}

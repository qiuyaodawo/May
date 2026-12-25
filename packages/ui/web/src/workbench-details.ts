import type { UiAction, UiClient, UiClientState, UiPanel } from "@sortedyuan/ui-client";
import { button, detailPanel, element, extensionContent, icon, type WebUiExtensions } from "./components.js";
import type { WebUiI18n } from "./i18n.js";
import { createModalDialog } from "./primitives/index.js";
import { shallowEqualArray, shallowEqualRecord, type Store } from "./store.js";

export interface DetailsDrawerOptions {
  readonly client: UiClient;
  readonly store: Store<UiClientState>;
  readonly root: HTMLElement;
  readonly container: HTMLElement;
  readonly i18n: WebUiI18n;
  readonly extensions?: WebUiExtensions;
  readonly getTitle: () => string;
  readonly titleElement?: HTMLElement;
  readonly headerAction?: HTMLElement;
  readonly hideDetails: () => void;
  readonly act: (command: string, args?: Record<string, string>) => void;
  readonly perform: (action: UiAction) => void;
  readonly signal: AbortSignal;
}

interface DetailsSlice {
  readonly panels: readonly UiPanel[] | undefined;
  readonly notice: string | undefined;
  readonly commands: readonly string[] | undefined;
  readonly pending: boolean;
}

function samePanel(a: UiPanel, b: UiPanel): boolean {
  if (a === b) return true;
  if (a.id !== b.id || a.title !== b.title || a.fields.length !== b.fields.length) return false;
  for (let i = 0; i < a.fields.length; i++) {
    const fa = a.fields[i];
    const fb = b.fields[i];
    if (!fa || !fb || fa.label !== fb.label || fa.value !== fb.value) return false;
  }
  const actionsA = a.actions ?? [];
  const actionsB = b.actions ?? [];
  if (actionsA.length !== actionsB.length) return false;
  for (let i = 0; i < actionsA.length; i++) {
    const aa = actionsA[i];
    const ab = actionsB[i];
    if (
      !aa ||
      !ab ||
      aa.label !== ab.label ||
      aa.command !== ab.command ||
      aa.confirm !== ab.confirm ||
      aa.input?.name !== ab.input?.name ||
      aa.input?.label !== ab.input?.label ||
      aa.input?.value !== ab.input?.value ||
      !shallowEqualRecord(
        aa.args as Record<string, unknown> | undefined,
        ab.args as Record<string, unknown> | undefined,
      )
    ) {
      return false;
    }
  }
  return true;
}

function samePanels(a: readonly UiPanel[] | undefined, b: readonly UiPanel[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const pa = a[i];
    const pb = b[i];
    if (!pa || !pb || !samePanel(pa, pb)) return false;
  }
  return true;
}

function sameDetailsSlice(a: DetailsSlice, b: DetailsSlice): boolean {
  return (
    a.pending === b.pending &&
    a.notice === b.notice &&
    shallowEqualArray(a.commands, b.commands) &&
    samePanels(a.panels, b.panels)
  );
}

export function mountWorkspaceDetails(options: DetailsDrawerOptions): void {
  const {
    client,
    store,
    root,
    container,
    i18n,
    extensions,
    getTitle,
    titleElement,
    headerAction,
    hideDetails,
    act,
    perform,
    signal,
  } = options;

  const openRenameDialog = () => {
    const modal = createModalDialog({
      title: i18n.t("details.renameSession"),
      container: root,
      signal,
    });
    const input = element("input", "token-input");
    input.value = getTitle();
    input.maxLength = 160;
    input.required = true;
    input.setAttribute("aria-label", i18n.t("details.sessionName"));

    const save = element("button", "button primary", i18n.t("details.save"));
    save.type = "submit";
    modal.insert(input);
    modal.actions.append(
      button(i18n.t("details.cancel"), () => modal.close()),
      save,
    );
    modal.form.onsubmit = (event) => {
      event.preventDefault();
      act("session.rename", { title: input.value });
      modal.close();
    };
    modal.open();
    input.focus();
  };

  if (titleElement) {
    titleElement.addEventListener(
      "dblclick",
      () => {
        if (store.get().snapshot?.commands.includes("session.rename")) {
          openRenameDialog();
        }
      },
      { signal },
    );
  }

  store.select<DetailsSlice>(
    (state) => ({
      panels: state.snapshot?.panels,
      notice: state.snapshot?.notice,
      commands: state.snapshot?.commands,
      pending: state.busy || state.selecting,
    }),
    (slice) => {
      const state = store.get();
      const has = (name: string) => slice.commands?.includes(name) ?? false;
      if (titleElement) {
        if (has("session.rename")) titleElement.title = i18n.t("details.renameSession");
        else titleElement.removeAttribute("title");
      }
      container.replaceChildren();
      const detailsHeader = element("div", "details-header");
      const headerActions = element("div", "details-header-actions");
      if (headerAction) headerActions.append(headerAction);
      const closeBtn = button("", hideDetails, "icon-button");
      closeBtn.setAttribute("aria-label", i18n.t("details.close"));
      closeBtn.title = i18n.t("details.close");
      closeBtn.append(icon("close"), element("span", "sr-only", i18n.t("details.close")));
      headerActions.append(closeBtn);
      detailsHeader.append(element("h2", "", i18n.t("details.title")), headerActions);
      container.append(detailsHeader);

      for (const panel of slice.panels ?? []) {
        const content =
          extensionContent(extensions?.panels?.[panel.id], panel, {
            state,
            command: client.command.bind(client),
          }) ?? detailPanel(panel);
        if (panel.actions?.length) {
          const actions = element("div", "detail-actions");
          for (const action of panel.actions) {
            const control = button(action.label, () => perform(action));
            control.disabled = slice.pending || !has(action.command);
            actions.append(control);
          }
          content.append(actions);
        }
        container.append(content);
      }

      const actions = element("div", "detail-actions");
      const detailCommands: ReadonlyArray<readonly [string, string]> = [
        ["context.compact", i18n.t("details.compactContext")],
        ["task.recover", i18n.t("details.recoverTask")],
        ["task.dispatch", i18n.t("details.dispatchTask")],
      ];
      for (const [command, label] of detailCommands) {
        if (has(command)) {
          const action = button(label, () => act(command));
          action.disabled = slice.pending;
          actions.append(action);
        }
      }
      if (has("session.rename")) {
        actions.append(button(i18n.t("details.renameSession"), openRenameDialog));
      }
      if (actions.childElementCount > 0) container.append(actions);
      if (slice.notice) container.append(element("p", "detail-note", slice.notice));
    },
    { equals: sameDetailsSlice, signal, immediate: true },
  );
}

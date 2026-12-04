import type { UiAction, UiClient, UiClientState, UiCompletion } from "@sortedyuan/ui-client";
import { filterLocalCommandCompletions, isQuitSlashCommand } from "./command-filter.js";
import { renderCommandInteractionPanel } from "./command-interaction.js";
import { button, element } from "./components.js";
import { createWebUiI18n, type WebUiI18n } from "./i18n.js";
import { createModalDialog } from "./primitives/index.js";

export function createCommandUI(
  client: UiClient,
  composer: HTMLTextAreaElement,
  local: (command: string) => boolean,
  options?: { readonly i18n?: WebUiI18n },
) {
  const i18n = options?.i18n ?? createWebUiI18n();
  const controller = new AbortController();

  const root = element("section", "command-workbench");
  root.setAttribute("aria-label", "命令与交互");
  const output = element("section", "command-output");
  output.hidden = true;
  const forms = element("section", "command-forms");
  const suggestions = element("div", "command-suggestions");
  suggestions.hidden = true;
  suggestions.id = "command-suggestions";
  suggestions.setAttribute("role", "listbox");
  suggestions.setAttribute("aria-label", "命令补全");
  composer.setAttribute("aria-controls", suggestions.id);
  root.append(output, forms);

  let state = client.state;
  let signature = "";
  let request = 0;
  let index = 0;
  let items: readonly UiCompletion[] = [];
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const panels = new Map<string, HTMLElement>();
  const dialogs = new Set<HTMLDialogElement>();

  const appendError = (parent: HTMLElement, reason: unknown) => {
    const text = element("p", "dialog-error", reason instanceof Error ? reason.message : i18n.t("app.operationFailed"));
    text.setAttribute("role", "alert");
    parent.append(text);
  };

  function clearSuggestions() {
    request++;
    items = [];
    suggestions.replaceChildren();
    suggestions.hidden = true;
    composer.removeAttribute("aria-activedescendant");
  }

  function choose(value: string) {
    composer.value = value;
    clearSuggestions();
    composer.dispatchEvent(new Event("input"));
    composer.focus();
  }

  function renderSuggestions() {
    suggestions.replaceChildren();
    suggestions.hidden = !items.length;
    for (const [position, item] of items.entries()) {
      const option = button(
        `${item.label}${item.description ? " · " + item.description : ""}`,
        () => choose(item.value),
        "command-suggestion",
      );
      option.id = `command-option-${position}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(index === position));
      suggestions.append(option);
    }
    if (items.length) composer.setAttribute("aria-activedescendant", `command-option-${index}`);
  }

  composer.addEventListener(
    "input",
    () => {
      clearTimeout(timer);
      clearSuggestions();
      const text = composer.value.trimStart();
      if (
        !state.snapshot?.controls ||
        state.connection !== "connected" ||
        !text.startsWith("/") ||
        text.length > 1024
      ) {
        return;
      }
      const id = request;
      timer = setTimeout(() => {
        client
          .complete(text)
          .then((result) => {
            if (disposed || id !== request || text !== composer.value.trimStart()) return;
            const display = filterLocalCommandCompletions(text, i18n.t("command.localSetting"));
            items = [...result.items, ...display];
            index = 0;
            renderSuggestions();
          })
          .catch((reason) => {
            if (!disposed && id === request) {
              clearSuggestions();
              appendError(suggestions, reason);
              suggestions.hidden = false;
            }
          });
      }, 100);
    },
    { signal: controller.signal },
  );

  composer.addEventListener(
    "keydown",
    (event) => {
      if (!items.length || event.isComposing) return;
      if (event.key === "Escape") {
        clearSuggestions();
        event.preventDefault();
        event.stopImmediatePropagation();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Tab") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.key === "Tab") {
          const active = items[index];
          if (active) choose(active.value);
        } else {
          index = (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
          renderSuggestions();
        }
      }
    },
    { signal: controller.signal },
  );

  function perform(action: UiAction) {
    const target = state.snapshot?.selectedId;
    const host = state.snapshot?.hostId;
    const execute = async (args: Record<string, string>) => {
      if (target !== client.state.snapshot?.selectedId || host !== client.state.snapshot?.hostId) {
        throw new Error(i18n.t("command.sessionChanged"));
      }
      await client.command(action.command, args, target);
    };
    if (!action.confirm && !action.input) {
      execute({ ...action.args }).catch((reason) => appendError(output, reason));
      return;
    }

    const modal = createModalDialog({
      title: action.label,
      signal: controller.signal,
      onClose: () => {
        dialogs.delete(modal.dialog);
      },
    });
    if (action.confirm) modal.insert(element("p", "", action.confirm));
    const field = element("input", "token-input");
    if (action.input) {
      field.value = action.input.value;
      field.required = true;
      field.maxLength = 160;
      field.setAttribute("aria-label", action.input.label);
      modal.insert(field);
    }
    const submitBtn = element("button", "button primary", i18n.t("command.confirm"));
    submitBtn.type = "submit";
    modal.actions.append(
      button(i18n.t("command.cancel"), () => modal.close()),
      submitBtn,
    );
    modal.form.onsubmit = (event) => {
      event.preventDefault();
      submitBtn.disabled = true;
      modal.clearError();
      execute({ ...action.args, ...(action.input ? { [action.input.name]: field.value } : {}) }).then(
        () => modal.close(),
        (reason) => {
          submitBtn.disabled = false;
          modal.setError(reason, i18n.t("app.operationFailed"));
        },
      );
    };
    dialogs.add(modal.dialog);
    modal.open();
  }

  return {
    root,
    suggestions,
    perform,
    async submit(text: string): Promise<boolean> {
      if (!state.snapshot?.controls || !text.trimStart().startsWith("/")) return false;
      clearSuggestions();
      if (local(text.trim())) return true;
      if (isQuitSlashCommand(text)) {
        const brand = state.snapshot.product.title || i18n.hostName;
        perform({
          label: i18n.t("command.quitLabel", { brand }),
          confirm: i18n.t("command.quitConfirm", { brand }),
          command: state.snapshot.controls.inputCommand,
          args: { text },
        });
        return true;
      }
      await client.command(state.snapshot.controls.inputCommand, { text });
      return true;
    },
    update(next: UiClientState) {
      const outputChanged = next.output !== state.output;
      if (
        next.snapshot?.selectedId !== state.snapshot?.selectedId ||
        next.snapshot?.hostId !== state.snapshot?.hostId
      ) {
        clearSuggestions();
        for (const dialog of dialogs) dialog.close();
      }
      state = next;
      const nextSignature = JSON.stringify([
        state.output,
        state.busy,
        state.snapshot?.controls?.busy,
        state.snapshot?.commands,
      ]);
      if (signature !== nextSignature) {
        signature = nextSignature;
        output.replaceChildren();
        output.hidden = !state.output;
        if (state.output) {
          output.append(element("h3", "", state.output.title), element("pre", "tool-content", state.output.text));
          const actions = element("div", "command-actions");
          for (const action of state.output.actions ?? []) {
            const control = button(action.label, () => perform(action));
            control.disabled = state.busy || !state.snapshot?.commands.includes(action.command);
            actions.append(control);
          }
          output.append(actions);
        }
      }
      const pending = state.snapshot?.controls?.forms ?? [];
      for (const [id, panel] of panels) {
        if (!pending.some((item) => item.id === id)) {
          panel.remove();
          panels.delete(id);
        }
      }
      for (const item of pending) {
        if (!panels.has(item.id)) {
          const panel = renderCommandInteractionPanel(client, item, appendError);
          panels.set(item.id, panel);
          forms.append(panel);
        }
      }
      root.hidden = output.hidden && !pending.length;
      if (outputChanged && state.output) root.scrollIntoView({ block: "nearest" });
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      clearSuggestions();
      controller.abort();
      for (const dialog of dialogs) dialog.close();
      dialogs.clear();
      panels.clear();
      root.remove();
      suggestions.remove();
    },
  };
}

import type { UiClient } from "@sortedyuan/ui-client";
import { button, element } from "./components.js";
import { createWebUiI18n, type WebUiI18n } from "./i18n.js";
import { createModalDialog } from "./primitives/index.js";
import type { createUiTasks } from "./tasks.js";
import type { WebUiOptions } from "./types.js";

export function createConnectionDialog(
  client: UiClient,
  options: Pick<WebUiOptions, "initialToken" | "connectionHint" | "authentication">,
  tasks: ReturnType<typeof createUiTasks>,
  i18n: WebUiI18n = createWebUiI18n(),
  signal?: AbortSignal,
): HTMLDialogElement {
  const modal = createModalDialog({
    title: i18n.t("connection.dialogTitle"),
    removeOnClose: false,
    ...(signal ? { signal } : {}),
  });
  modal.heading.id = "connection-title";
  modal.dialog.setAttribute("aria-labelledby", modal.heading.id);

  const explanation = element("p", "", options.connectionHint ?? i18n.t("connection.defaultHint"));
  const tokenLabel = element("label", "field-label", options.authentication?.label ?? i18n.t("connection.tokenLabel"));
  tokenLabel.htmlFor = "control-token";
  const tokenInput = element("input", "token-input");
  tokenInput.type = "password";
  tokenInput.id = "control-token";
  tokenInput.required = true;
  tokenInput.minLength = options.authentication ? 1 : 32;
  tokenInput.maxLength = options.authentication ? 1024 : 256;
  tokenInput.autocomplete = options.authentication ? "current-password" : "off";

  const connectSubmit = element("button", "button primary", i18n.t("connection.connect"));
  connectSubmit.type = "submit";
  const disconnect = button(i18n.t("connection.disconnect"), () => {
    tasks.run(client.disconnect());
    tokenInput.value = "";
    if (options.authentication) {
      tasks.run(
        options.authentication.logout().then(
          () => modal.close(),
          (error) => {
            modal.setError(error, i18n.t("connection.logoutFailed"));
          },
        ),
      );
    } else {
      modal.close();
    }
  });

  modal.actions.append(
    button(i18n.t("connection.close"), () => modal.close()),
    disconnect,
  );
  modal.insert(explanation);
  if (options.initialToken === undefined) {
    modal.insert(tokenLabel);
    modal.insert(tokenInput);
    modal.actions.append(connectSubmit);
  }

  modal.form.onsubmit = (event) => {
    event.preventDefault();
    if (options.initialToken !== undefined) return;
    connectSubmit.disabled = true;
    modal.clearError();
    const credential = tokenInput.value;
    tokenInput.value = "";
    const login = options.authentication
      ? options.authentication.login(credential)
      : Promise.resolve(credential.trim());
    tasks.run(
      login
        .then((token) => client.connect(token))
        .then(
          () => {
            modal.close();
          },
          (error) => {
            modal.setError(error, i18n.t("connection.connectFailed"));
          },
        )
        .finally(() => {
          connectSubmit.disabled = false;
        }),
    );
  };

  return modal.dialog;
}

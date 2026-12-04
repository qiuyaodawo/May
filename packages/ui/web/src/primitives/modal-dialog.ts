import { element } from "../dom.js";

let nextDialogId = 0;

/** @experimental */
export interface ModalDialogOptions {
  readonly title: string;
  readonly className?: string;
  readonly formClassName?: string;
  readonly container?: HTMLElement;
  readonly removeOnClose?: boolean;
  readonly restoreFocus?: boolean;
  readonly signal?: AbortSignal;
  readonly onClose?: () => void;
}

/** @experimental */
export interface ModalDialogHandle {
  readonly dialog: HTMLDialogElement;
  readonly form: HTMLFormElement;
  readonly heading: HTMLHeadingElement;
  readonly error: HTMLParagraphElement;
  readonly actions: HTMLDivElement;
  insert(node: Node): void;
  setError(reason: unknown, fallback?: string): void;
  clearError(): void;
  open(): void;
  close(): void;
}

/**
 * Accessible native `<dialog>` primitive with focus restoration, Escape handling,
 * `aria-modal` / `aria-labelledby`, and CSS-class-only styling (zero inline styles).
 * @experimental
 */
export function createModalDialog(options: ModalDialogOptions): ModalDialogHandle {
  const removeOnClose = options.removeOnClose ?? true;
  const restoreFocus = options.restoreFocus ?? true;
  const dialogClass = options.className ? `connect-dialog ${options.className}` : "connect-dialog";
  const formClass = options.formClassName ?? "modal-dialog-form";

  const dialog = element("dialog", dialogClass);
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");

  const titleId = `may-modal-title-${++nextDialogId}`;
  dialog.setAttribute("aria-labelledby", titleId);

  const form = element("form", formClass);
  const heading = element("h2", "", options.title);
  heading.id = titleId;

  const error = element("p", "dialog-error");
  error.setAttribute("role", "alert");
  error.hidden = true;

  const actions = element("div", "dialog-actions");
  form.append(heading, error, actions);
  dialog.append(form);

  let previousActive: HTMLElement | null = null;
  let closedCallbackFired = false;

  const controller = new AbortController();
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener(
        "abort",
        () => {
          if (dialog.open) dialog.close();
          if (removeOnClose) dialog.remove();
          controller.abort();
        },
        { once: true, signal: controller.signal },
      );
    }
  }

  dialog.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (dialog.open) dialog.close();
      }
    },
    { signal: controller.signal },
  );

  dialog.addEventListener(
    "close",
    () => {
      if (removeOnClose) {
        dialog.remove();
        controller.abort();
      }
      if (!closedCallbackFired) {
        if (removeOnClose) closedCallbackFired = true;
        options.onClose?.();
      }
      if (restoreFocus && previousActive && previousActive.isConnected) {
        previousActive.focus();
      }
      previousActive = null;
    },
    { signal: controller.signal },
  );

  const open = () => {
    if (options.signal?.aborted) return;
    previousActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.isConnected) {
      (options.container ?? document.body).append(dialog);
    }
    if (!dialog.open) dialog.showModal();
  };

  const close = () => {
    if (dialog.open) {
      dialog.close();
    } else if (removeOnClose && dialog.isConnected) {
      dialog.remove();
      controller.abort();
    }
  };

  const setError = (reason: unknown, fallback = "操作失败。") => {
    const message = reason instanceof Error ? reason.message : typeof reason === "string" && reason ? reason : fallback;
    error.textContent = message;
    error.hidden = !message;
  };

  const clearError = () => {
    error.textContent = "";
    error.hidden = true;
  };

  return {
    dialog,
    form,
    heading,
    error,
    actions,
    insert(node: Node) {
      form.insertBefore(node, error);
    },
    setError,
    clearError,
    open,
    close,
  };
}

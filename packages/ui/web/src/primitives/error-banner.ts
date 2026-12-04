import { element } from "../dom.js";

/** @experimental */
export interface ErrorBannerHandle {
  readonly element: HTMLDivElement;
  readonly localMessage: () => string | null;
  show(error: unknown, fallback?: string): void;
  sync(remoteError: string | null | undefined): void;
  clear(): void;
  isVisible(): boolean;
}

/**
 * Accessible alert banner / toast primitive for transient local and host errors.
 * @experimental
 */
export function createErrorBanner(className = "error-banner"): ErrorBannerHandle {
  const box = element("div", className);
  box.hidden = true;
  box.setAttribute("role", "alert");

  let localError: string | null = null;
  let hostError: string | null = null;

  const render = () => {
    const message = hostError ?? localError;
    box.textContent = message ?? "";
    box.hidden = !message;
  };

  return {
    element: box,
    localMessage: () => localError,
    show(error: unknown, fallback = "操作失败。") {
      localError = error instanceof Error ? error.message : typeof error === "string" && error ? error : fallback;
      render();
    },
    sync(remoteError: string | null | undefined) {
      hostError = remoteError ?? null;
      render();
    },
    clear() {
      localError = null;
      render();
    },
    isVisible: () => !box.hidden,
  };
}

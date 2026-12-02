import { element, type WebUiPreferenceStorage } from "./dom.js";

export interface ResizeHandleOptions {
  readonly target: HTMLElement;
  readonly cssVar: string;
  readonly side: "left" | "right";
  readonly min: number;
  readonly max: number;
  readonly initial: number;
  readonly label: string;
  readonly storageKey?: string;
  readonly storage?: WebUiPreferenceStorage;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function readStoredWidth(
  key: string | undefined,
  min: number,
  max: number,
  fallback: number,
  storage?: WebUiPreferenceStorage,
): number {
  if (!key) return fallback;
  try {
    const raw = (storage ?? globalThis.localStorage)?.getItem(key);
    if (!raw) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clamp(parsed, min, max) : fallback;
  } catch {
    return fallback;
  }
}

function writeStoredWidth(key: string | undefined, value: number, storage?: WebUiPreferenceStorage): void {
  if (!key) return;
  try {
    (storage ?? globalThis.localStorage)?.setItem(key, String(value));
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

export function createResizeHandle(options: ResizeHandleOptions) {
  const handle = element("div", `resize-handle resize-handle-${options.side}`);
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-orientation", "vertical");
  handle.setAttribute("aria-label", options.label);
  handle.setAttribute("aria-valuemin", String(options.min));
  handle.setAttribute("aria-valuemax", String(options.max));
  handle.tabIndex = 0;

  let width = readStoredWidth(options.storageKey, options.min, options.max, options.initial, options.storage);
  let activePointerId: number | undefined;
  let startX = 0;
  let startWidth = width;

  function applyWidth(next: number, persist: boolean): void {
    width = clamp(next, options.min, options.max);
    options.target.style.setProperty(options.cssVar, `${width}px`);
    handle.setAttribute("aria-valuenow", String(width));
    if (persist) writeStoredWidth(options.storageKey, width, options.storage);
  }

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    activePointerId = event.pointerId;
    startX = event.clientX;
    startWidth = width;
    handle.classList.add("dragging");
    document.body.classList.add("is-resizing");
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  };

  const onPointerMove = (event: PointerEvent) => {
    if (activePointerId !== event.pointerId) return;
    const delta = options.side === "right" ? event.clientX - startX : startX - event.clientX;
    applyWidth(startWidth + delta, false);
  };

  const finishDrag = (event: PointerEvent) => {
    if (activePointerId !== event.pointerId) return;
    activePointerId = undefined;
    handle.classList.remove("dragging");
    document.body.classList.remove("is-resizing");
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    writeStoredWidth(options.storageKey, width, options.storage);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 40 : 16;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      applyWidth(width + (options.side === "right" ? -step : step), true);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      applyWidth(width + (options.side === "right" ? step : -step), true);
    } else if (event.key === "Home") {
      event.preventDefault();
      applyWidth(options.min, true);
    } else if (event.key === "End") {
      event.preventDefault();
      applyWidth(options.max, true);
    }
  };

  handle.addEventListener("pointerdown", onPointerDown);
  handle.addEventListener("pointermove", onPointerMove);
  handle.addEventListener("pointerup", finishDrag);
  handle.addEventListener("pointercancel", finishDrag);
  handle.addEventListener("lostpointercapture", finishDrag);
  handle.addEventListener("keydown", onKeyDown);

  applyWidth(width, false);

  return {
    element: handle,
    dispose(): void {
      handle.removeEventListener("pointerdown", onPointerDown);
      handle.removeEventListener("pointermove", onPointerMove);
      handle.removeEventListener("pointerup", finishDrag);
      handle.removeEventListener("pointercancel", finishDrag);
      handle.removeEventListener("lostpointercapture", finishDrag);
      handle.removeEventListener("keydown", onKeyDown);
      document.body.classList.remove("is-resizing");
    },
  };
}

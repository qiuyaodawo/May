import type { UiBlock, UiClient, UiClientState, UiDiagnostic, UiInteraction, UiPanel } from "@sortedyuan/ui-client";
import { createElement, icons } from "./icons.js";

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function button(label: string, action: () => void, className = "button"): HTMLButtonElement {
  const el = element("button", className, label);
  el.type = "button";
  el.onclick = action;
  return el;
}

export function icon(name: keyof typeof icons): SVGElement {
  return createElement(icons[name], { "aria-hidden": "true", "stroke-width": 1.6 });
}

export const statusLabel = (status: string): string =>
  ({
    queued: "排队中",
    running: "运行中",
    completed: "已完成",
    failed: "失败",
    cancelled: "已取消",
    blocked: "待处理",
    idle: "空闲",
    streaming: "正在生成",
    interrupted: "已中断",
    "awaiting-approval": "等待审批",
    "not-started": "未执行",
    denied: "已拒绝",
    unverified: "尚未验证",
    disabled: "未启用",
    delivered: "已送达",
    pending: "待处理",
    unknown: "结果未知",
  })[status] ?? status;

/** Trusted host-application extensions, never JavaScript supplied by an agent event.
 * Extensions add content; the shell owns status labels, raw evidence and decision controls.
 * @experimental
 */
export type WebUiRenderer<T> = (value: T, context?: WebUiContext) => HTMLElement | null;

/** @experimental */
export interface WebUiExtensions {
  readonly presentations?: Readonly<Record<string, Readonly<Record<number, WebUiRenderer<UiBlock>>>>>;
  readonly tools?: Readonly<Record<string, WebUiRenderer<UiBlock>>>;
  readonly approvalDetails?: Readonly<Record<string, WebUiRenderer<UiInteraction>>>;
  readonly diagnostics?: Readonly<Record<string, WebUiRenderer<UiDiagnostic>>>;
  readonly panels?: Readonly<Record<string, WebUiRenderer<UiPanel>>>;
}

/** @experimental */
export interface WebUiContext {
  readonly state: UiClientState;
  readonly command: UiClient["command"];
  readonly readMedia?: UiClient["readMedia"];
}

/**
 * Synchronous UI preference persistence adapter (defaults to `localStorage` in browsers).
 * Desktop hosts can inject an origin-independent adapter so theme and pane sizes survive restarts.
 * @experimental
 */
export interface WebUiPreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Optional composer attachment provider (e.g. desktop drag-and-drop `@path` references).
 * Slash commands bypass attachment injection; normal submissions capture a snapshot so files added
 * while a command is in flight are preserved when that submission commits.
 * @experimental
 */
export interface WebUiAttachmentProvider {
  hasAttachments(): boolean;
  captureSubmission(): { readonly prefix: string; readonly commit: () => void } | null;
  subscribe(listener: () => void): () => void;
}

/** Unsupported versions, declined renderers and exceptions cannot break the workbench. */
export function extensionContent<T>(
  renderer: WebUiRenderer<T> | undefined,
  value: T,
  context?: WebUiContext,
): HTMLElement | null {
  try {
    const node = renderer?.(value, context);
    return node instanceof HTMLElement ? node : null;
  } catch {
    return null;
  }
}

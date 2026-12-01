import type { UiBlock, UiDiagnostic } from "@sortedyuan/ui-client";
import { element, extensionContent, icon, statusLabel, type WebUiContext, type WebUiExtensions } from "./dom.js";

const CONSPICUOUS_DURATION_MS = 1_000;

export function formatDuration(durationMs: number): string {
  if (durationMs < 1_000) return `${Math.round(durationMs)}ms`;
  const seconds = durationMs / 1_000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `${minutes}m ${rem}s`;
}

function toolIconName(name: string | undefined): "terminal" | "search" | "file" | "code" {
  const lower = (name ?? "").toLocaleLowerCase();
  if (lower.includes("bash") || lower.includes("shell") || lower.includes("exec") || lower.includes("command"))
    return "terminal";
  if (lower.includes("grep") || lower.includes("glob") || lower.includes("search") || lower.includes("find"))
    return "search";
  if (lower.includes("read") || lower.includes("write") || lower.includes("edit") || lower.includes("file"))
    return "file";
  return "code";
}

function summarizeInput(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        for (const key of ["path", "filePath", "command", "query", "pattern", "url", "symbol", "name"]) {
          const val = record[key];
          if (typeof val === "string" && val.trim()) {
            const oneLine = val.replace(/\s+/gu, " ").trim();
            return oneLine.length > 64 ? `${oneLine.slice(0, 64)}…` : oneLine;
          }
        }
      }
    } catch {
      // Fall back to first-line preview for partial or non-JSON input.
    }
  }
  const firstLine = (trimmed.split("\n")[0] ?? "").trim();
  return firstLine.length > 64 ? `${firstLine.slice(0, 64)}…` : firstLine;
}

function approvalText(approval: NonNullable<UiBlock["approval"]>): string {
  if (approval.status === "pending") return "审批记录：曾请求审批；是否仍可处理，以当前审批区为准";
  if (approval.status === "denied") return "审批记录：已拒绝";
  if (approval.status === "cancelled") return "审批记录：审批已取消";
  if (approval.scope === "persistent") {
    return approval.scopeDescription ? `审批记录：已持续允许（${approval.scopeDescription}）` : "审批记录：已持续允许";
  }
  return approval.scope === "session" ? "审批记录：已允许（本会话）" : "审批记录：已允许（仅此一次）";
}

export interface ToolCardHelpers {
  readonly statusHint: (status?: string) => string;
  readonly appendDiagnostic: (
    root: HTMLElement,
    value: UiDiagnostic,
    extensions: WebUiExtensions,
    context?: WebUiContext,
  ) => void;
  readonly messageContent: (block: UiBlock, context?: WebUiContext) => HTMLElement;
}

export function renderToolCard(
  block: UiBlock,
  extensions: WebUiExtensions,
  context: WebUiContext | undefined,
  helpers: ToolCardHelpers,
): HTMLElement {
  const status = block.status ?? "unknown";
  const details = element("details", `tool-card status-${status}`);
  const summary = element("summary");

  const leadIcon = icon(toolIconName(block.title));
  const titleEl = element("span", "tool-name", block.title ?? "工具调用");
  const argPreview = summarizeInput(block.input);

  summary.append(leadIcon, titleEl);
  if (argPreview) {
    const argEl = element("span", "tool-arg-preview", argPreview);
    argEl.title = argPreview;
    summary.append(argEl);
  }
  if (block.durationMs !== undefined && block.durationMs >= CONSPICUOUS_DURATION_MS) {
    summary.append(element("span", "tool-duration", formatDuration(block.durationMs)));
  }

  const badge = element("span", `status ${status}`, statusLabel(status));
  summary.append(badge, icon("expand"));
  details.append(summary);

  const gutter = element("div", "tool-gutter");

  if (block.runId || block.toolCallId || block.durationMs !== undefined) {
    const metaParts: string[] = [];
    if (block.runId || block.toolCallId) {
      metaParts.push(`运行 ${block.runId ?? "—"} · 调用 ${block.toolCallId ?? "—"}`);
    }
    if (block.durationMs !== undefined) {
      metaParts.push(`耗时 ${formatDuration(block.durationMs)}`);
    }
    gutter.append(element("p", "execution-reference", metaParts.join(" · ")));
  }

  if (block.approval) {
    gutter.append(element("p", "approval-record", approvalText(block.approval)));
  }

  const hint = helpers.statusHint(block.status);
  if (hint) gutter.append(element("p", "state-hint", hint));
  if (block.progress) gutter.append(element("p", "tool-progress", block.progress));

  if (block.input) {
    gutter.append(element("h4", "", "输入"), element("pre", "tool-content", block.input));
  }
  if (block.text) {
    gutter.append(
      element("h4", "", block.status === "completed" ? "输出" : "已收到的输出"),
      element("pre", "tool-content", block.text),
    );
  }
  if (block.content?.some((part) => part.type === "image")) {
    gutter.append(helpers.messageContent(block, context));
  }
  if (block.diagnostic) {
    helpers.appendDiagnostic(gutter, block.diagnostic, extensions, context);
  }

  const tool = block.title ? extensionContent(extensions.tools?.[block.title], block, context) : null;
  if (tool) {
    const supplement = element("div", "tool-extension");
    supplement.append(tool);
    gutter.append(supplement);
  }

  if (block.presentation) {
    const custom = extensionContent(
      extensions.presentations?.[block.presentation.kind]?.[block.presentation.version],
      block,
      context,
    );
    gutter.append(custom ?? element("pre", "tool-content", block.presentation.text));
  }

  details.append(gutter);
  return details;
}

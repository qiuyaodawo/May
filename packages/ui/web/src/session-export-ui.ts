import type { UiBlock, UiSnapshot } from "@sortedyuan/ui-client";
import { button, element, icon } from "./dom.js";

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:sk|pk|rk|api|key|tok|ghp|gho|ghu|ghs|glpat|xoxb|xoxp)[-_][A-Za-z0-9_-]{12,}\b/gu,
  /\bAIza[0-9A-Za-z_-]{20,}\b/gu,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/giu,
  /\b[A-Fa-f0-9]{32,}\b/gu,
];

const PATH_PATTERNS: readonly RegExp[] = [
  /[A-Za-z]:[\\/](?:[^\s"'`<>|]+[\\/])*[^\s"'`<>|]*/gu,
  /(?:^|[\s"'`(])\/(?:Users|home|var|etc|tmp|opt|mnt|Volumes|root)(?:\/[^\s"'`<>|)]+)+/gu,
];

/**
 * Redacts likely secrets, tokens, and host file paths while keeping structural diagnostics intact.
 * @experimental
 */
export function sanitizeExportText(text: string): string {
  let result = text;
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, "[REDACTED_SECRET]");
  }
  for (const pattern of PATH_PATTERNS) {
    result = result.replace(pattern, (match) => {
      const lead = /^\s|["'`(]/u.test(match) ? (match[0] ?? "") : "";
      return `${lead}[REDACTED_PATH]`;
    });
  }
  return result;
}

/**
 * Exports loaded conversation blocks to a clean Markdown document.
 * @experimental
 */
export function exportSessionToMarkdown(snapshot: UiSnapshot, blocks: readonly UiBlock[]): string {
  const active = snapshot.resources.find((item) => item.id === snapshot.selectedId);
  const title = active?.title || snapshot.product.title || "May Session";
  const lines: string[] = [
    `# ${title}`,
    "",
    `- Product: ${snapshot.product.title}`,
    `- Session ID: ${snapshot.selectedId ?? "none"}`,
    `- Exported At: ${new Date().toISOString()}`,
    "",
    "---",
    "",
  ];

  for (const block of blocks) {
    if (block.kind === "user") {
      lines.push("## User", "", block.text.trim(), "");
    } else if (block.kind === "assistant") {
      lines.push("## Assistant", "");
      if (block.reasoning?.trim()) {
        lines.push("<details><summary>Reasoning</summary>", "", block.reasoning.trim(), "", "</details>", "");
      }
      if (block.text.trim()) lines.push(block.text.trim(), "");
      if (block.diagnostic) {
        lines.push(
          `> Error${block.diagnostic.code ? ` (${block.diagnostic.code})` : ""}: ${block.diagnostic.message}`,
          "",
        );
      }
    } else if (block.kind === "tool") {
      const status = block.status ? ` [${block.status}]` : "";
      lines.push(`### Tool: ${block.title ?? "tool"}${status}`, "");
      if (block.input?.trim()) {
        lines.push("Input:", "```", block.input.trim(), "```", "");
      }
      if (block.text.trim()) {
        lines.push("Output:", "```", block.text.trim(), "```", "");
      }
      if (block.diagnostic) {
        lines.push(`Diagnostic: ${block.diagnostic.message}`, "");
      }
    } else {
      lines.push(`> Notice${block.status ? ` (${block.status})` : ""}: ${block.text.trim()}`, "");
    }
  }
  return lines.join("\n").trimEnd() + "\n";
}

/**
 * Exports loaded conversation blocks to a sanitized JSON document with secrets and paths redacted.
 * @experimental
 */
export function exportSessionToSanitizedJson(snapshot: UiSnapshot, blocks: readonly UiBlock[]): string {
  const active = snapshot.resources.find((item) => item.id === snapshot.selectedId);
  const payload = {
    schemaVersion: 1,
    sanitized: true,
    exportedAt: new Date().toISOString(),
    product: {
      id: snapshot.product.id,
      title: snapshot.product.title,
      resourceKind: snapshot.product.resourceKind,
    },
    session: {
      id: snapshot.selectedId,
      title: active ? sanitizeExportText(active.title) : null,
      status: active?.status ?? null,
    },
    contextUsage: snapshot.contextUsage ?? null,
    blocks: blocks.map((block) => ({
      id: block.id,
      kind: block.kind,
      title: block.title !== undefined ? sanitizeExportText(block.title) : null,
      status: block.status ?? null,
      runId: block.runId ?? null,
      startedAt: block.startedAt ?? null,
      durationMs: block.durationMs ?? null,
      text: sanitizeExportText(block.text),
      ...(block.input !== undefined ? { input: sanitizeExportText(block.input) } : {}),
      ...(block.reasoning !== undefined ? { reasoning: "[REDACTED_REASONING]" } : {}),
      ...(block.diagnostic
        ? {
            diagnostic: {
              ...(block.diagnostic.code ? { code: block.diagnostic.code } : {}),
              message: sanitizeExportText(block.diagnostic.message),
            },
          }
        : {}),
      ...(block.approval ? { approval: { status: block.approval.status, scope: block.approval.scope } } : {}),
    })),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** @experimental */
export function triggerBrowserDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeFilenameBase(snapshot: UiSnapshot): string {
  const active = snapshot.resources.find((item) => item.id === snapshot.selectedId);
  const raw = (active?.title || snapshot.selectedId || "may-session").trim();
  const slug = raw
    .replace(/[^\w\u4e00-\u9fff-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);
  return slug || "may-session";
}

/**
 * Header export button with dropdown menu for Markdown or Sanitized JSON download.
 * @experimental
 */
export function createSessionExportControl(
  getContext: () => {
    readonly snapshot: UiSnapshot | null;
    readonly blocks: readonly UiBlock[];
  },
): { readonly root: HTMLElement; update(enabled: boolean): void; dispose(): void } {
  const root = element("div", "export-control");
  const trigger = element("button", "icon-button export-trigger");
  trigger.type = "button";
  trigger.setAttribute("aria-label", "导出对话");
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.title = "导出当前对话（Markdown / 脱敏 JSON）";
  trigger.append(icon("download"));

  let menu: HTMLElement | null = null;
  const closeMenu = () => {
    if (menu) {
      menu.remove();
      menu = null;
      trigger.setAttribute("aria-expanded", "false");
    }
  };

  const runExport = (format: "markdown" | "json") => {
    closeMenu();
    const { snapshot, blocks } = getContext();
    if (!snapshot) return;
    const base = safeFilenameBase(snapshot);
    if (format === "markdown") {
      triggerBrowserDownload(`${base}.md`, exportSessionToMarkdown(snapshot, blocks), "text/markdown;charset=utf-8");
    } else {
      triggerBrowserDownload(
        `${base}.sanitized.json`,
        exportSessionToSanitizedJson(snapshot, blocks),
        "application/json;charset=utf-8",
      );
    }
  };

  const onOutsideClick = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (menu && !menu.contains(target) && !trigger.contains(target)) closeMenu();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && menu) {
      closeMenu();
      trigger.focus();
    }
  };

  trigger.addEventListener("click", () => {
    if (trigger.disabled) return;
    if (menu) {
      closeMenu();
      return;
    }
    const popover = element("div", "export-menu");
    popover.setAttribute("role", "menu");
    const mdBtn = button("导出为 Markdown (.md)", () => runExport("markdown"), "export-menu-item");
    mdBtn.setAttribute("role", "menuitem");
    const jsonBtn = button("导出脱敏 JSON (.json)", () => runExport("json"), "export-menu-item");
    jsonBtn.setAttribute("role", "menuitem");
    popover.append(mdBtn, jsonBtn);
    root.append(popover);
    menu = popover;
    trigger.setAttribute("aria-expanded", "true");
  });

  window.addEventListener("mousedown", onOutsideClick);
  window.addEventListener("keydown", onKeyDown);
  root.append(trigger);

  return {
    root,
    update(enabled: boolean) {
      trigger.disabled = !enabled;
      if (!enabled) closeMenu();
    },
    dispose() {
      closeMenu();
      window.removeEventListener("mousedown", onOutsideClick);
      window.removeEventListener("keydown", onKeyDown);
    },
  };
}

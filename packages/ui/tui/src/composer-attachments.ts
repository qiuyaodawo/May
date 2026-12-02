import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { Component, RenderResult, RenderSize } from "./component.js";
import { sanitizeTerminalText, Text } from "./text.js";
import { DEFAULT_DARK_THEME, styleText, type TuiTheme } from "./theme.js";

/** @experimental */
export interface ComposerAttachment {
  readonly id: string;
  readonly kind: "image";
  readonly path: string;
  readonly label: string;
}

/** @experimental */
export type ComposerShellMode = "none" | "shell" | "shell-no-context";

/** @experimental */
export interface ComposerAttachmentBarOptions {
  readonly theme?: TuiTheme;
  readonly shellMode?: ComposerShellMode;
}

const IMAGE_EXTENSION_RE = /\.(?:png|jpe?g|webp|gif)$/iu;

/**
 * Detect whether the composer input targets shell execution (`!` or `!!` excluded from context).
 * @experimental
 */
export function detectComposerShellMode(value: string): ComposerShellMode {
  const trimmed = value.trimStart();
  if (trimmed.startsWith("!!")) return "shell-no-context";
  if (trimmed.startsWith("!")) return "shell";
  return "none";
}

/**
 * Extract local image file paths (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`) from pasted text.
 * Only returns paths when the entire pasted payload consists of one or more local image paths.
 * @experimental
 */
export function detectLocalImagePaths(raw: string): readonly string[] {
  const trimmed = raw.trim();
  if (trimmed === "") return [];
  const candidates = splitPathCandidates(trimmed);
  if (candidates.length === 0) return [];
  const resolved: string[] = [];
  for (const candidate of candidates) {
    const normalized = normalizeLocalImagePath(candidate);
    if (normalized === undefined) return [];
    resolved.push(normalized);
  }
  return resolved;
}

/**
 * Mutable attachment store for image chips attached to the terminal composer.
 * @experimental
 */
export class ComposerAttachmentManager {
  private readonly items: ComposerAttachment[] = [];
  private sequence = 0;

  get list(): readonly ComposerAttachment[] {
    return [...this.items];
  }

  get count(): number {
    return this.items.length;
  }

  addImagePath(filePath: string): ComposerAttachment {
    const existing = this.items.find((item) => item.path === filePath);
    if (existing !== undefined) return existing;
    this.sequence += 1;
    const attachment: ComposerAttachment = {
      id: `attachment-${this.sequence}`,
      kind: "image",
      path: filePath,
      label: sanitizeTerminalText(basename(filePath) || filePath),
    };
    this.items.push(attachment);
    return attachment;
  }

  addFromPaste(raw: string): readonly ComposerAttachment[] {
    const paths = detectLocalImagePaths(raw);
    return paths.map((filePath) => this.addImagePath(filePath));
  }

  remove(id: string): boolean {
    const index = this.items.findIndex((item) => item.id === id);
    if (index < 0) return false;
    this.items.splice(index, 1);
    return true;
  }

  removeLast(): ComposerAttachment | undefined {
    return this.items.pop();
  }

  clear(): readonly ComposerAttachment[] {
    return this.items.splice(0);
  }
}

/**
 * Compact header/dock bar rendering attached image chips and optional shell mode indicator.
 * @experimental
 */
export class ComposerAttachmentBar implements Component {
  constructor(
    private readonly attachments: readonly ComposerAttachment[],
    private readonly options: ComposerAttachmentBarOptions = {},
  ) {}

  render(size: RenderSize): RenderResult {
    const theme = this.options.theme ?? DEFAULT_DARK_THEME;
    const parts: string[] = [];
    const shellMode = this.options.shellMode ?? "none";
    if (shellMode === "shell") {
      parts.push(styleText(" ! SHELL ", theme.warning));
    } else if (shellMode === "shell-no-context") {
      parts.push(styleText(" !! SHELL (no context) ", theme.warning));
    }
    for (const attachment of this.attachments) {
      parts.push(styleText(`[img: ${sanitizeTerminalText(attachment.label)} ×]`, theme.accent));
    }
    if (parts.length === 0) return { lines: [] };
    return new Text(parts.join(" "), { wrap: false }).render(size);
  }
}

function splitPathCandidates(value: string): string[] {
  const results: string[] = [];
  let index = 0;
  while (index < value.length) {
    while (index < value.length && /\s/u.test(value[index] ?? "")) index += 1;
    if (index >= value.length) break;
    const ch = value[index];
    if (ch === '"' || ch === "'") {
      const close = value.indexOf(ch, index + 1);
      if (close < 0) return [];
      results.push(value.slice(index + 1, close));
      index = close + 1;
      continue;
    }
    const start = index;
    while (index < value.length && !/[\r\n]/u.test(value[index] ?? "")) {
      if (value[index] === " " && value[index - 1] !== "\\") {
        const rest = value.slice(index).trimStart();
        if (
          rest.startsWith("/") ||
          rest.startsWith("~/") ||
          rest.startsWith("./") ||
          rest.startsWith("../") ||
          rest.startsWith("file://") ||
          /^[a-zA-Z]:[\\/]/u.test(rest) ||
          rest.startsWith('"') ||
          rest.startsWith("'")
        ) {
          break;
        }
      }
      index += 1;
    }
    results.push(value.slice(start, index).trim());
  }
  return results;
}

function normalizeLocalImagePath(candidate: string): string | undefined {
  let value = candidate.trim();
  if (value === "") return undefined;
  if (/^https?:\/\//iu.test(value)) return undefined;
  if (value.startsWith("file://")) {
    try {
      value = fileURLToPath(value);
    } catch {
      return undefined;
    }
  } else {
    value = value.replace(/\\ /gu, " ");
  }
  const looksLikeLocalPath =
    value.startsWith("/") ||
    value.startsWith("~/") ||
    value.startsWith("./") ||
    value.startsWith("../") ||
    value.startsWith("\\\\") ||
    /^[a-zA-Z]:[\\/]/u.test(value);
  if (!looksLikeLocalPath) return undefined;
  if (!IMAGE_EXTENSION_RE.test(value)) return undefined;
  return value;
}

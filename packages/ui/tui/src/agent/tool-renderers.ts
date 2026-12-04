import { sanitizeTerminalText } from "../text.js";
import { stripVTControlCharacters } from "node:util";
import type { TextDocumentLine } from "../text-selection.js";
import { styleText, type TuiTheme } from "../theme.js";
import { highlightSyntax, inferSyntaxLanguageFromPath } from "../syntax-highlight.js";
import { renderHighlightedDiff, type RenderDiffOptions } from "../diff-highlight.js";
import {
  decodeToolChangePreviewPresentation,
  TOOL_CHANGE_PREVIEW_PRESENTATION_KIND,
  TOOL_CHANGE_PREVIEW_PRESENTATION_VERSION,
  type ToolChangePreview,
} from "@sortedyuan/coding-tools/change-preview";
import type { ToolPresentationProjection, ToolPresentationProjector, ToolTranscriptItem } from "./transcript-types.js";

/** @experimental */
export interface ToolTranscriptRenderOptions {
  readonly expanded: boolean;
  readonly selected?: boolean;
  readonly maximumOutputCharacters: number;
  readonly theme: TuiTheme;
  readonly detailsHint?: string;
}

/** @experimental */
export interface ToolTranscriptRenderer {
  render(item: ToolTranscriptItem, options: ToolTranscriptRenderOptions): string;
  renderDocument?(item: ToolTranscriptItem, options: ToolTranscriptRenderOptions): readonly TextDocumentLine[];
}

/**
 * Instance-scoped registry: applications can replace presentation without global state.
 * @experimental
 */
export class ToolRendererRegistry {
  private readonly renderers = new Map<string, ToolTranscriptRenderer>();
  private generation = 0;
  get revision(): number {
    return this.generation;
  }

  constructor(private readonly fallback: ToolTranscriptRenderer = genericRenderer) {}

  register(name: string, renderer: ToolTranscriptRenderer): this {
    const normalized = name.trim();
    if (normalized === "") throw new Error("Tool renderer name cannot be empty");
    this.renderers.set(normalized, renderer);
    this.generation++;
    return this;
  }

  render(item: ToolTranscriptItem, options: ToolTranscriptRenderOptions): string {
    return this.renderDocument(item, options)
      .map((line) => line.value)
      .join("\n");
  }

  renderDocument(item: ToolTranscriptItem, options: ToolTranscriptRenderOptions): readonly TextDocumentLine[] {
    const renderer = this.renderers.get(item.call.name) ?? this.fallback;
    return (
      renderer.renderDocument?.(item, options) ??
      renderer
        .render(item, options)
        .split("\n")
        .map((line) => copyLine(line))
    );
  }
}

/**
 * Create renderers for the standard May coding tools.
 * @experimental
 */
export function createCodingToolRendererRegistry(): ToolRendererRegistry {
  return new ToolRendererRegistry()
    .register("shell", shellRenderer)
    .register("bash", shellRenderer)
    .register("read", readRenderer)
    .register("edit", fileChangeRenderer)
    .register("write", fileChangeRenderer)
    .register("lsp_rename", renameRenderer);
}

/**
 * Display data that the standard coding renderers read from a tool transcript item.
 * @experimental
 */
export type CodingToolPresentation =
  | { readonly type: "change"; readonly preview: ToolChangePreview }
  | { readonly type: "rename"; readonly previews: readonly ToolChangePreview[] };

const codingToolPresentations = new WeakSet<CodingToolPresentation>();

/**
 * Create the presentation projector for the standard May coding tools.
 * @experimental
 */
export function createCodingToolPresentationProjector(): ToolPresentationProjector {
  return (presentation) => {
    if (
      presentation.version === 1 &&
      (presentation.kind === "may.lsp-rename-preview" || presentation.kind === "maybecode.lsp-rename-preview")
    ) {
      const data = presentation.data;
      if (!data || typeof data !== "object" || !("files" in data) || !Array.isArray(data.files))
        throw new TypeError("Invalid LSP rename preview");
      const previews = data.files.map((file: unknown) => {
        const preview = decodeToolChangePreviewPresentation(
          TOOL_CHANGE_PREVIEW_PRESENTATION_KIND,
          TOOL_CHANGE_PREVIEW_PRESENTATION_VERSION,
          file,
        );
        if (!preview) throw new TypeError("Invalid LSP rename file preview");
        return preview;
      });
      return codingToolProjection("lsp_rename", {}, { type: "rename", previews });
    }
    const preview = decodeToolChangePreviewPresentation(presentation.kind, presentation.version, presentation.data);
    return preview ? codingChangePresentation(preview) : undefined;
  };
}

/**
 * Wrap a decoded change preview for `TranscriptStore.attachToolPresentation()`.
 * @experimental
 */
export function codingChangePresentation(preview: ToolChangePreview): ToolPresentationProjection {
  return codingToolProjection(preview.tool, { path: preview.path }, { type: "change", preview });
}

/**
 * Read the display data attached by the standard coding projector.
 * @experimental
 */
export function readCodingToolPresentation(item: ToolTranscriptItem): CodingToolPresentation | undefined {
  const value = item.presentation;
  return typeof value === "object" && value !== null && codingToolPresentations.has(value as CodingToolPresentation)
    ? (value as CodingToolPresentation)
    : undefined;
}

function codingToolProjection(
  toolName: string,
  input: unknown,
  value: CodingToolPresentation,
): ToolPresentationProjection {
  codingToolPresentations.add(value);
  return { toolName, input, value };
}

const shellRenderer = documentRenderer((item, options) => {
  const command = stringField(item.call.input, "command") ?? inputSummary(item.call.input);
  const lines = [header(item, options, command)];
  appendProgress(lines, item, options);

  const output = objectValue(item.output);
  const stdout = stringField(output, "stdout") ?? item.streamedOutput;
  const stderr = stringField(output, "stderr") ?? "";
  if (stdout !== "") appendOutput(lines, stdout, options);
  if (stderr !== "") {
    lines.push(copyLine(styleText("  stderr", options.theme.error), 2));
    appendOutput(lines, stderr, options, options.theme.error);
  }
  if (item.status === "completed") {
    const exitCode = primitiveField(output, "exitCode");
    const signal = primitiveField(output, "signal");
    const result = exitCode === undefined ? "completed" : `exit ${String(exitCode)}`;
    lines.push(
      copyLine(
        styleText(
          `  └─ ${result}${signal == null ? "" : ` · ${String(signal)}`}`,
          exitCode === 0 || exitCode === undefined ? options.theme.muted : options.theme.warning,
        ),
        5,
      ),
    );
  }
  appendFailure(lines, item, options);
  return lines;
});

const readRenderer = documentRenderer((item, options) => {
  const inputPath = stringField(item.call.input, "path") ?? "<unknown>";
  const output = objectValue(item.output);
  const path = stringField(output, "path") ?? inputPath;
  const start = numberField(output, "startLine");
  const end = numberField(output, "endLine");
  const total = numberField(output, "totalLines");
  const range = start === undefined || end === undefined ? "" : `:${start}-${end}`;
  const lines = [header(item, options, `${path}${range}`)];
  appendProgress(lines, item, options);
  if (options.expanded) {
    const content = stringField(output, "content");
    if (content !== undefined && content !== "") {
      appendOutput(lines, content, options, options.theme.toolOutput, true, start ?? 1, path);
    }
  } else if (total !== undefined) {
    const count = start === undefined || end === undefined ? 0 : Math.max(0, end - start + 1);
    const description = `${count} of ${total} lines`;
    lines.push(
      copyLine(
        styleText(
          `  └─ ${count} of ${total} lines${options.detailsHint === undefined ? "" : ` · ${options.detailsHint}`}`,
          options.theme.muted,
        ),
        5,
        5 + description.length,
      ),
    );
  }
  appendFailure(lines, item, options);
  return lines;
});

const fileChangeRenderer = documentRenderer((item, options) => {
  const inputPath = stringField(item.call.input, "path") ?? "<unknown>";
  const presentation = readCodingToolPresentation(item);
  const preview = presentation?.type === "change" ? presentation.preview : undefined;
  const detail =
    preview?.status === "ready" ? `${preview.path}  +${preview.additions} -${preview.deletions}` : inputPath;
  const lines = [header(item, options, detail)];
  appendProgress(lines, item, options);

  if (preview?.status === "ready") {
    if (options.expanded && preview.diff !== "") {
      lines.push(...renderDiff(preview.diff, options.theme, { path: preview.path, intraLine: true }));
    } else {
      const hint = options.detailsHint === undefined ? "" : ` · ${options.detailsHint}`;
      lines.push(copyLine(styleText(`  └─ ${preview.kind}${hint}`, options.theme.muted), 5, 5 + preview.kind.length));
    }
  } else if (preview?.status === "unavailable") {
    lines.push(
      copyLine(styleText(`  Diff unavailable: ${sanitizeTerminalText(preview.reason)}`, options.theme.warning), 2),
    );
  }
  if (item.status === "completed" && preview === undefined) {
    appendOutput(lines, stringify(item.output), options);
  }
  appendFailure(lines, item, options);
  return lines;
});

const genericRenderer = documentRenderer((item, options) => {
  const lines = [header(item, options, inputSummary(item.call.input))];
  appendProgress(lines, item, options);
  const output =
    item.streamedOutput !== "" ? item.streamedOutput : item.status === "completed" ? stringify(item.output) : "";
  if (output !== "") appendOutput(lines, output, options);
  appendFailure(lines, item, options);
  return lines;
});

const renameRenderer = documentRenderer((item, options) => {
  const lines = [header(item, options, inputSummary(item.call.input))];
  appendProgress(lines, item, options);
  const presentation = readCodingToolPresentation(item);
  for (const preview of presentation?.type === "rename" ? presentation.previews : []) {
    lines.push(copyLine(styleText(`  ${sanitizeTerminalText(preview.path)}`, options.theme.toolTitle), 2));
    if (preview.status === "ready") {
      if (options.expanded)
        lines.push(...renderDiff(preview.diff, options.theme, { path: preview.path, intraLine: true }));
      else lines.push(copyLine(styleText(`  +${preview.additions} -${preview.deletions}`, options.theme.muted), 2));
    } else lines.push(copyLine(styleText(`  ${sanitizeTerminalText(preview.reason)}`, options.theme.warning), 2));
  }
  if (item.status === "completed") appendOutput(lines, stringify(item.output), options);
  appendFailure(lines, item, options);
  return lines;
});

function documentRenderer(
  renderDocument: (item: ToolTranscriptItem, options: ToolTranscriptRenderOptions) => readonly TextDocumentLine[],
): ToolTranscriptRenderer {
  return {
    renderDocument,
    render: (item, options) =>
      renderDocument(item, options)
        .map((line) => line.value)
        .join("\n"),
  };
}

function header(item: ToolTranscriptItem, options: ToolTranscriptRenderOptions, detail: string): TextDocumentLine {
  const marker =
    item.status === "completed"
      ? "✓"
      : item.status === "failed" || item.status === "denied"
        ? "✗"
        : item.status === "unknown"
          ? "?"
          : item.status === "not-started"
            ? "○"
            : "●";
  const markerStyle =
    item.status === "completed"
      ? options.theme.toolSuccess
      : item.status === "failed" || item.status === "denied"
        ? options.theme.toolError
        : item.status === "unknown" || item.status === "not-started"
          ? options.theme.warning
          : options.theme.toolPending;
  const safeDetail = sanitizeTerminalText(detail).replace(/\s+/gu, " ").trim();
  const selection = options.selected === true ? styleText("▸", options.theme.accent) : " ";
  return copyLine(
    `${selection} ${styleText(marker, markerStyle)} ` +
      `${styleText(sanitizeTerminalText(item.call.name), options.theme.toolTitle)}` +
      `${safeDetail === "" ? "" : `  ${safeDetail}`}`,
    4,
  );
}

function appendProgress(
  lines: TextDocumentLine[],
  item: ToolTranscriptItem,
  options: ToolTranscriptRenderOptions,
): void {
  for (const progress of item.progress.slice(options.expanded ? 0 : -2)) {
    lines.push(copyLine(styleText(`  ↳ ${sanitizeTerminalText(progress)}`, options.theme.muted), 4));
  }
}

function appendOutput(
  lines: TextDocumentLine[],
  value: string,
  options: ToolTranscriptRenderOptions,
  outputStyle = options.theme.toolOutput,
  forceExpanded = false,
  numberFrom?: number,
  filePath?: string,
): void {
  const safe = sanitizeTerminalText(value).replace(/\s+$/gu, "");
  if (safe === "") return;
  const maximumLines = options.expanded || forceExpanded ? Number.POSITIVE_INFINITY : 4;
  const limitedCharacters = truncateCharacters(safe, options.maximumOutputCharacters);
  const allLines = limitedCharacters.split("\n");
  const displayed = allLines.slice(0, maximumLines);
  const language = inferSyntaxLanguageFromPath(filePath);
  const highlighted =
    language === undefined
      ? undefined
      : highlightSyntax(displayed.join("\n"), {
          language,
          theme: options.theme,
          baseStyle: outputStyle,
        });
  const numberWidth = String((numberFrom ?? 1) + allLines.length - 1).length;
  for (const [index, line] of displayed.entries()) {
    const label = numberFrom === undefined ? "" : `${String(numberFrom + index).padStart(numberWidth)} │ `;
    const styledBody =
      highlighted === undefined
        ? styleText(label + line, outputStyle)
        : `${styleText(label, options.theme.muted)}${highlighted[index] ?? styleText(line, outputStyle)}`;
    lines.push(copyLine(`${styleText("  │", options.theme.border)} ${styledBody}`, 4 + label.length));
  }
  const omittedLines = allLines.length - displayed.length;
  if (omittedLines > 0) {
    const hint = options.detailsHint === undefined ? "" : ` · ${options.detailsHint}`;
    lines.push({ value: styleText(`  … ${omittedLines} more lines${hint}`, options.theme.muted) });
  } else if (limitedCharacters.endsWith("…") && safe !== limitedCharacters) {
    lines.push({ value: styleText("  … output truncated", options.theme.muted) });
  }
}

function appendFailure(
  lines: TextDocumentLine[],
  item: ToolTranscriptItem,
  options: ToolTranscriptRenderOptions,
): void {
  const status =
    item.status === "unknown"
      ? "Outcome unknown"
      : item.status === "not-started"
        ? "Not executed"
        : item.status === "denied"
          ? "Permission denied"
          : undefined;
  if (status !== undefined) lines.push(copyLine(styleText(`  ${status}`, options.theme.warning), 2));
  if (item.status !== "completed" && item.status !== "running" && item.error !== undefined) {
    lines.push(
      copyLine(
        styleText(
          `  ${sanitizeTerminalText(item.error)}`,
          item.status === "failed" ? options.theme.error : options.theme.warning,
        ),
        2,
      ),
    );
  }
}

/** @experimental */
export function renderDiff(diff: string, theme: TuiTheme, options: RenderDiffOptions = {}): TextDocumentLine[] {
  return renderHighlightedDiff(diff, theme, options);
}

function copyLine(value: string, start = 0, end = stripVTControlCharacters(value).length): TextDocumentLine {
  return { value, copy: { start, end } };
}

function inputSummary(input: unknown): string {
  if (input === undefined) return "";
  const value = stringify(input).replace(/\s+/gu, " ");
  return value === "{}" ? "" : truncateCharacters(value, 160);
}

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

function stringField(value: unknown, name: string): string | undefined {
  const object = objectValue(value);
  return typeof object?.[name] === "string" ? object[name] : undefined;
}

function numberField(value: unknown, name: string): number | undefined {
  const object = objectValue(value);
  return typeof object?.[name] === "number" ? object[name] : undefined;
}

function primitiveField(value: unknown, name: string): string | number | boolean | null | undefined {
  const object = objectValue(value);
  const field = object?.[name];
  return field === null || ["string", "number", "boolean"].includes(typeof field)
    ? (field as string | number | boolean | null)
    : undefined;
}

function truncateCharacters(value: string, maximum: number): string {
  return value.length <= maximum
    ? value
    : `${value.slice(0, Math.max(0, maximum - 1)).replace(/[\uD800-\uDBFF]$/u, "")}…`;
}

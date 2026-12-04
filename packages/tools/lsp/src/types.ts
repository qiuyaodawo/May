import type {
  CodingExecutionEnvironment,
  WorkspaceDiagnostic,
  WorkspaceFileFeedback,
  WorkspaceFileGuard,
  WorkspaceFileFeedbackResult,
  WorkspacePath,
  ToolChangePreview,
} from "@sortedyuan/coding-tools";
import type { CallHierarchyIncomingCall, CallHierarchyOutgoingCall, TextEdit } from "vscode-languageserver-protocol";

/** @experimental */
export interface LanguageServerDefinition {
  readonly id: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly languages?: Readonly<Record<string, readonly string[]>>;
  readonly initializationOptions?: unknown;
  readonly settings?: Readonly<Record<string, unknown>>;
  readonly env?: Readonly<Record<string, string>>;
}
/** @experimental */
export interface LanguageServerManagerOptions {
  readonly execution: CodingExecutionEnvironment;
  readonly servers: readonly LanguageServerDefinition[];
  readonly dataDirectory: string;
  readonly guard?: WorkspaceFileGuard;
  readonly startTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly diagnosticsTimeoutMs?: number;
  readonly inlineDiagnosticsMs?: number;
  readonly shutdownTimeoutMs?: number;
  readonly maxFileBytes?: number;
  readonly maxResults?: number;
  readonly maxHoverChars?: number;
  readonly maxEditDiagnostics?: number;
  readonly maxDiagnostics?: number;
  readonly maxServers?: number;
  readonly diagnosticSeverities?: readonly WorkspaceDiagnostic["severity"][];
}
/** @experimental */
export type SymbolPosition = { readonly path: string; readonly line: number } & (
  | { readonly symbol: string; readonly occurrence?: number; readonly column?: never }
  | { readonly column: number; readonly symbol?: never; readonly occurrence?: never }
);
/** @experimental */
export type LspLocation =
  | {
      readonly path: string;
      readonly line: number;
      readonly column: number;
      readonly endLine: number;
      readonly endColumn: number;
      readonly preview: string;
    }
  | { readonly outsideWorkspace: true; readonly environmentPath: string };
/** @experimental */
export interface ServerBusy {
  readonly titles: readonly string[];
}
/** @experimental */
export interface LocationList {
  readonly locations: readonly LspLocation[];
  readonly truncated: boolean;
  readonly serverBusy?: ServerBusy;
  readonly completenessWarning?: string;
}
/** @experimental */
export type LspCallDirection = "incoming" | "outgoing";
/** @experimental */
export interface LspCallHierarchy {
  readonly items: readonly {
    readonly name: string;
    readonly location: LspLocation;
    readonly calls: readonly {
      readonly name: string;
      readonly location: LspLocation;
      readonly fromRanges: (CallHierarchyIncomingCall | CallHierarchyOutgoingCall)["fromRanges"];
    }[];
  }[];
  readonly truncated: boolean;
}
/** @experimental */
export interface LspCodeActionList {
  readonly actions: readonly {
    readonly title: string;
    readonly kind?: string;
    readonly preferred?: boolean;
    readonly disabled?: string;
    readonly hasCommand: boolean;
    readonly files?: readonly ToolChangePreview[];
    readonly previewError?: string;
  }[];
  readonly truncated: boolean;
}
/** @experimental */
export interface LspFormattingPreview {
  readonly edits: readonly TextEdit[];
  readonly preview?: ToolChangePreview;
}
/** @experimental */
export interface HoverText {
  readonly text: string;
  readonly truncated: boolean;
  readonly serverBusy?: ServerBusy;
}
/** @experimental */
export interface LspSymbol {
  readonly name: string;
  readonly kind: number;
  readonly location: LspLocation;
  readonly containerName?: string;
}
/** @experimental */
export interface SymbolList {
  readonly symbols: readonly LspSymbol[];
  readonly truncated: boolean;
  readonly serverBusy?: ServerBusy;
}
/** @experimental */
export type FileDiagnostics = WorkspaceFileFeedbackResult["diagnostics"] & { readonly serverBusy?: ServerBusy };
/** @experimental */
export interface LanguageServerStatus {
  readonly id: string;
  readonly languages: Readonly<Record<string, readonly string[]>>;
  readonly state: "stopped" | "starting" | "running" | "failed";
  readonly command?: string;
  readonly args?: readonly string[];
  readonly pid?: number;
  readonly progress: readonly string[];
  readonly lastError?: string;
  readonly stderr: string;
  readonly logs: string;
  readonly recovery?: string;
}
/** @experimental */
export interface RenameFile {
  readonly path: WorkspacePath;
  readonly original: string;
  readonly updated: string;
  readonly originalHash: string;
  readonly updatedHash: string;
  readonly edits: readonly TextEdit[];
}
/** @experimental */
export interface RenamePlan {
  readonly files: readonly RenameFile[];
  readonly newName: string;
  readonly completenessWarning?: string;
}
/** @experimental */
export interface RenameOutput {
  readonly files: readonly { readonly path: string; readonly edits: number }[];
  readonly diagnostics: Readonly<Record<string, FileDiagnostics>>;
  readonly completenessWarning?: string;
}
/** @experimental */
export const LSP_RENAME_PREVIEW_PRESENTATION_KIND = "may.lsp-rename-preview";

/** @experimental */
export function isLspRenamePreviewPresentationKind(kind: string): boolean {
  return kind === LSP_RENAME_PREVIEW_PRESENTATION_KIND || kind === "maybecode.lsp-rename-preview";
}

/** @experimental */
export interface RenamePreview {
  readonly kind: typeof LSP_RENAME_PREVIEW_PRESENTATION_KIND;
  readonly files: readonly ToolChangePreview[];
  readonly completenessWarning?: string;
}
/** @experimental */
export interface LanguageServerManager {
  status(): readonly LanguageServerStatus[];
  diagnostics(path: string, signal: AbortSignal): Promise<FileDiagnostics>;
  takeDeferredDiagnostics(path: string, signal: AbortSignal): Promise<FileDiagnostics>;
  definition(position: SymbolPosition, signal: AbortSignal): Promise<readonly LspLocation[]>;
  implementation(position: SymbolPosition, signal: AbortSignal): Promise<LocationList>;
  codeActions(position: SymbolPosition, preview: boolean, signal: AbortSignal): Promise<LspCodeActionList>;
  callHierarchy(position: SymbolPosition, direction: LspCallDirection, signal: AbortSignal): Promise<LspCallHierarchy>;
  formatting(
    path: string,
    options: { readonly tabSize: number; readonly insertSpaces: boolean },
    signal: AbortSignal,
  ): Promise<LspFormattingPreview>;
  references(position: SymbolPosition, includeDeclaration: boolean, signal: AbortSignal): Promise<LocationList>;
  hover(position: SymbolPosition, signal: AbortSignal): Promise<HoverText>;
  documentSymbols(path: string, signal: AbortSignal): Promise<SymbolList>;
  workspaceSymbols(language: string, query: string, signal: AbortSignal): Promise<SymbolList>;
  planRename(position: SymbolPosition, newName: string, signal: AbortSignal): Promise<RenamePlan>;
  executeRename(plan: RenamePlan, signal: AbortSignal, guard?: WorkspaceFileGuard): Promise<RenameOutput>;
  cacheRename(toolCallId: string, input: SymbolPosition & { readonly newName: string }, plan: RenamePlan): void;
  takeRename(toolCallId: string, input: SymbolPosition & { readonly newName: string }): RenamePlan | undefined;
  readonly fileFeedback: WorkspaceFileFeedback;
  restart(serverId: string): Promise<void>;
  close(): Promise<void>;
}

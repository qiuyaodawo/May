import type { DisplayPart, ImageData } from "@sortedyuan/media";
/**
 * JSON-only presentation contract. Host policy, not this manifest, grants authority.
 * @experimental
 */
export interface UiProduct {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly resourceKind: "session" | "task";
  readonly suggestions: readonly string[];
}

/** @experimental */
export interface UiBadge {
  readonly label: string;
  readonly tone?: "neutral" | "warning";
}

/** @experimental */
export interface UiWorkspaceGit {
  readonly path: string;
  readonly status: "ready" | "initializing" | "disabled" | "error";
  readonly autoCommit: boolean;
  readonly branch?: string;
  readonly commit?: string;
  readonly detached?: boolean;
  readonly error?: string;
}

/** @experimental */
export interface UiForkPoint {
  readonly blockId?: string;
  readonly id: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly createdAt: number;
  readonly userPreview: string;
  readonly assistantPreview: string;
  readonly available: boolean;
  readonly reason?: string;
  readonly parentPointId?: string;
  readonly commit?: string;
  readonly branch?: string;
  readonly worktreeAvailable?: boolean;
}

/** @experimental */
export interface UiCheckpoint {
  readonly runId: string;
  readonly pointId?: string;
  readonly startCommit?: string;
  readonly endCommit?: string;
  readonly branch?: string;
  readonly status: "saved" | "failed" | "unavailable";
  readonly error?: string;
}

/** @experimental */
export interface UiFileDiff {
  readonly path: string;
  readonly previousPath?: string;
  readonly status: "added" | "modified" | "deleted" | "renamed" | "copied" | "untracked";
  readonly binary: boolean;
  readonly additions: number;
  readonly deletions: number;
  readonly patch: string;
}

/** @experimental */
export interface UiWorkspaceDiff {
  readonly runId?: string;
  readonly restorePreviewId?: string;
  readonly scope: "run" | "session" | "workspace";
  readonly title: string;
  readonly from?: string;
  readonly to?: string;
  readonly uncommitted: boolean;
  readonly files: readonly UiFileDiff[];
}

/** @experimental */
export interface UiWorktree {
  readonly id: string;
  readonly path: string;
  readonly branch: string;
  readonly sourceSessionId: string;
  readonly pointId: string;
  readonly commit: string;
  readonly sessionIds: readonly string[];
  readonly status: "ready" | "creating" | "error";
  readonly error?: string;
}

/** @experimental */
export interface UiResource {
  readonly id: string;
  readonly kind: "session" | "task";
  readonly title: string;
  readonly status: string;
  readonly updatedAt: number;
}

/** @experimental */
export type UiBlockStatus =
  | "queued"
  | "streaming"
  | "running"
  | "awaiting-approval"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "unknown"
  | "not-started"
  | "denied";
/** @experimental */
export interface UiDiagnostic {
  readonly message: string;
  readonly code?: string;
}
/** @experimental */
export interface UiPresentation {
  readonly kind: string;
  readonly version: number;
  readonly text: string;
}
/**
 * A historical decision is evidence, never an actionable request.
 * @experimental
 */
export interface UiApprovalRecord {
  readonly id: string;
  readonly status: "pending" | "allowed" | "denied" | "cancelled";
  readonly scope?: "once" | "session" | "persistent";
  readonly scopeDescription?: string;
}

/** @experimental */
export interface UiBlock {
  readonly content?: readonly DisplayPart[];
  readonly id: string;
  readonly kind: "user" | "assistant" | "tool" | "notice";
  readonly text: string;
  readonly title?: string;
  readonly status?: UiBlockStatus;
  readonly runId?: string;
  readonly toolCallId?: string;
  readonly startedAt?: number;
  readonly durationMs?: number;
  readonly approval?: UiApprovalRecord;
  readonly diagnostic?: UiDiagnostic;
  readonly progress?: string;
  readonly reasoning?: string;
  readonly input?: string;
  readonly presentation?: UiPresentation;
}

/** @experimental */
export interface UiInteraction {
  readonly id: string;
  readonly kind: "approval";
  readonly title: string;
  readonly detail: string;
  /** Links a current host request to its transcript evidence, not an execution command. */
  readonly blockId: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly choices: readonly { readonly value: string; readonly label: string }[];
}

/** @experimental */
export interface UiPanel {
  readonly id: string;
  readonly title: string;
  readonly fields: readonly { readonly label: string; readonly value: string }[];
  readonly actions?: readonly UiAction[];
}

/** @experimental */
export interface UiChoice {
  readonly command: string;
  readonly label: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

/** @experimental */
export interface UiAction {
  readonly label: string;
  readonly command: string;
  readonly args: Readonly<Record<string, string>>;
  readonly confirm?: string;
  readonly input?: { readonly name: string; readonly label: string; readonly value: string };
}
/** @experimental */
export interface UiCommandOutput {
  readonly title: string;
  readonly text: string;
  readonly actions?: readonly UiAction[];
}
/** @experimental */
export interface UiForm {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly mode: "form" | "review" | "url";
  readonly editable: boolean;
  readonly value: string;
  readonly url?: string;
}
/** @experimental */
export interface UiControls {
  readonly inputCommand: string;
  readonly responseCommand: string;
  readonly cancelCommand: string;
  readonly busy: boolean;
  readonly forms: readonly UiForm[];
}
/** @experimental */
export interface UiCompletion {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}

/** @experimental */
export interface UiContextUsage {
  readonly usedTokens?: number;
  readonly maxTokens?: number;
  readonly percent?: number;
  readonly compacting?: boolean;
  readonly estimatedCostUsd?: number;
}

/** @experimental */
export interface UiImageAttachmentInput {
  readonly data: string;
  readonly mimeType: string;
  readonly filename?: string;
}

/** @experimental */
export interface UiSnapshot {
  readonly workspace?: UiWorkspaceGit;
  readonly forkPoints?: readonly UiForkPoint[];
  readonly checkpoints?: readonly UiCheckpoint[];
  readonly worktrees?: readonly UiWorktree[];
  readonly badges?: readonly UiBadge[];
  readonly contextUsage?: UiContextUsage;
  readonly version: 1;
  /** New on each host start; prevents replay of an uncertain command after restart. */
  readonly hostId: string;
  readonly revision: number;
  readonly product: UiProduct;
  readonly resources: readonly UiResource[];
  /** 完整资源目录的成员、分页顺序或搜索文本变化时更新。 */
  readonly resourcesVersion?: string;
  readonly selectedId: string | null;
  /** 工作区当前会话，与 selectedId 相同；任务宿主省略此字段。 */
  readonly activeId?: string;
  readonly blocks: readonly UiBlock[];
  readonly historyPage?: { readonly nextCursor: string | null; readonly total: number };
  readonly reads?: { readonly resources: boolean; readonly history: boolean; readonly fields: boolean };
  readonly interactions: readonly UiInteraction[];
  /** Namespaced, explicitly implemented commands, not arbitrary method names. */
  readonly commands: readonly string[];
  readonly panels: readonly UiPanel[];
  readonly choices: readonly UiChoice[];
  readonly notice?: string;
  readonly controls?: UiControls;
}

/** @experimental */
export interface UiCommand {
  readonly version: 1;
  readonly hostId: string;
  readonly requestId: string;
  readonly name: string;
  readonly targetId: string | null;
  /** 切换、新建和删除会话时必须提供的当前会话 ID。 */
  readonly expectedActiveId?: string;
  readonly args: Readonly<Record<string, string>>;
  /** Optional image attachments for multimodal message submission. */
  readonly attachments?: readonly UiImageAttachmentInput[];
  /** Optional human explanation attached to approval denial or operator decisions. */
  readonly feedback?: string;
}

/** @experimental */
export interface UiReceipt {
  readonly selectedId?: string | null;
  readonly output?: UiCommandOutput;
  readonly diff?: UiWorkspaceDiff;
  readonly disconnect?: boolean;
}

/** @experimental */
export interface UiPageRequest {
  readonly query?: string;
  readonly cursor?: string;
}
/** @experimental */
export interface UiPage<T> {
  readonly hostId: string;
  readonly items: readonly T[];
  readonly nextCursor: string | null;
  readonly total: number;
}
/** @experimental */
export type UiField = "input" | "text" | "reasoning" | "diagnostic" | "presentation" | "request";
/** @experimental */
export interface UiFieldRequest {
  readonly blockId: string;
  readonly field: UiField;
  readonly offset: number;
  readonly version?: string;
}
/** @experimental */
export interface UiFieldPage {
  readonly hostId: string;
  readonly text: string;
  readonly offset: number;
  readonly nextOffset: number | null;
  readonly total: number;
  readonly version: string;
}

/**
 * One owner consumes runtime events; many clients subscribe to invalidations.
 * @experimental
 */
export interface UiHost {
  media?(selectedId: string, id: string): Promise<ImageData>;
  readonly hostId: string;
  snapshot(selectedId?: string): Promise<UiSnapshot>;
  execute(command: UiCommand): Promise<UiReceipt>;
  subscribe(listener: () => void): () => void;
  resources?(request: UiPageRequest): Promise<UiPage<UiResource>>;
  history?(selectedId: string, request: UiPageRequest): Promise<UiPage<UiBlock>>;
  field?(selectedId: string, request: UiFieldRequest): Promise<UiFieldPage>;
  complete?(
    selectedId: string,
    text: string,
  ): Promise<{ readonly hostId: string; readonly items: readonly UiCompletion[] }>;
}

/** @experimental */
export class UiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "UiError";
  }
}

/** @experimental */
export function commandArgs(command: UiCommand, required: readonly string[], optional: readonly string[] = []): void {
  if (
    required.some((key) => !command.args[key]?.trim()) ||
    Object.keys(command.args).some((key) => !required.includes(key) && !optional.includes(key))
  ) {
    throw new UiError(400, "命令参数不正确。");
  }
}

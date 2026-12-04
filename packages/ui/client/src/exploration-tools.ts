/**
 * Canonical read-only exploration tools eligible for semantic grouping in both TUI and Web transcripts.
 * @experimental
 */
export const EXPLORATION_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read",
  "read_file",
  "readfile",
  "glob",
  "grep",
  "search",
  "find",
  "find_files",
  "list_dir",
  "list_files",
  "ls",
  "fetch",
  "web_fetch",
  "webfetch",
  "web_search",
  "websearch",
  "lsp_definition",
  "lsp_references",
  "lsp_hover",
  "lsp_symbols",
]);

/**
 * Interactive tools that must NEVER be collapsed into an exploration summary group.
 * @experimental
 */
export const NEVER_FOLD_TOOL_NAMES: ReadonlySet<string> = new Set([
  "question",
  "ask_user",
  "ask",
  "user_input",
  "mcp_question",
]);

/**
 * Tool execution statuses that must NEVER be collapsed because the user needs direct visibility.
 * @experimental
 */
export const UNSAFE_EXPLORATION_STATUSES: ReadonlySet<string> = new Set([
  "awaiting-approval",
  "failed",
  "denied",
  "unknown",
  "interrupted",
  "cancelled",
  "not-started",
]);

/**
 * Normalize a raw or namespaced tool name (e.g. `mcp:read_file`, `fs.read`) to its lowercase base name.
 * @experimental
 */
export function normalizeExplorationToolName(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim().toLowerCase();
  return trimmed.split(/[.:/]/u).at(-1) ?? trimmed;
}

/**
 * Return true when a tool name is classified as a safe read-only exploration tool.
 * @experimental
 */
export function isExplorationToolName(
  raw: string | undefined,
  allowed: ReadonlySet<string> = EXPLORATION_TOOL_NAMES,
): boolean {
  if (!raw) return false;
  const trimmed = raw.trim().toLowerCase();
  const normalized = normalizeExplorationToolName(trimmed);
  if (!normalized || NEVER_FOLD_TOOL_NAMES.has(normalized) || NEVER_FOLD_TOOL_NAMES.has(trimmed)) return false;
  return allowed.has(normalized) || allowed.has(trimmed);
}

/**
 * Return true when a tool status is safe to collapse into an exploration summary group.
 * @experimental
 */
export function isSafeExplorationToolStatus(status: string | undefined): boolean {
  return status === undefined || !UNSAFE_EXPLORATION_STATUSES.has(status);
}

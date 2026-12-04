/**
 * Canonical schema version for May session transcript exports (CLI event log and Web UI blocks).
 * @experimental
 */
export const SESSION_EXPORT_SCHEMA_VERSION = 1 as const;

/** @experimental */
export type SessionExportKind = "session-events" | "ui-blocks";

/**
 * Shared top-level metadata envelope emitted by both CLI and Web session JSON exports.
 * @experimental
 */
export interface SessionExportMetadata {
  readonly version: typeof SESSION_EXPORT_SCHEMA_VERSION;
  readonly schemaVersion: typeof SESSION_EXPORT_SCHEMA_VERSION;
  readonly exportKind: SessionExportKind;
  readonly sanitized: boolean;
  readonly exportedAt: string;
}

/**
 * Build the canonical metadata fields for a JSON session export.
 * @experimental
 */
export function createSessionExportMetadata(
  exportKind: SessionExportKind,
  sanitized: boolean,
  exportedAt: string = new Date().toISOString(),
): SessionExportMetadata {
  return {
    version: SESSION_EXPORT_SCHEMA_VERSION,
    schemaVersion: SESSION_EXPORT_SCHEMA_VERSION,
    exportKind,
    sanitized,
    exportedAt,
  };
}

const CREDENTIAL_PREFIX_PATTERN = /(?:^|[/:])(?:sk-|gh[pousr]_|glpat-|xox[baprs]-|AIza|eyJ)/u;

/**
 * Detect whether an identifier or token string starts with a known credential/secret prefix.
 * @experimental
 */
export function hasExportCredentialPrefix(value: string): boolean {
  return CREDENTIAL_PREFIX_PATTERN.test(value);
}

/**
 * Redact likely secrets, API keys, JWTs, bearer tokens, and high-entropy hex strings in free text.
 * @experimental
 */
export function redactExportSecrets(text: string, replacement = "[REDACTED_SECRET]"): string {
  return text
    .replace(
      /\b(?:sk|pk|rk|api|key|tok|ghp|gho|ghu|ghs|ghr|glpat|xoxb|xoxp|xoxa|xoxr|xoxs)[-_][A-Za-z0-9_-]{12,}\b/gu,
      replacement,
    )
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/gu, replacement)
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]*)?\b/gu, replacement)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/giu, replacement)
    .replace(/\b[A-Fa-f0-9]{32,}\b/gu, replacement);
}

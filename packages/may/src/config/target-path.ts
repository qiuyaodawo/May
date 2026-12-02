import { canonicalizePath } from "../internal/canonical-path.js";

/**
 * Resolve a configuration path to a single canonical target file path so that locks,
 * atomic replacements, and directory `fsync` operate on the same physical file even
 * when callers pass a symbolic link or aliased directory path.
 * @experimental
 */
export function resolveMayConfigTargetPath(path: string): Promise<string> {
  return canonicalizePath(path, "Configuration");
}

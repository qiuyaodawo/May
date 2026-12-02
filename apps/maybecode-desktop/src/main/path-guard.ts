import { stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { DroppedFileEntry } from "../shared/types.js";

/**
 * Blocks Windows UNC network shares (`\\host\share`, `//host/share`) and Win32 device paths (`\\?\...`, `\\.\...`)
 * so renderer-supplied paths cannot trigger outbound SMB/NTLM handshakes or raw device opens via `stat()`.
 */
export function isBlockedUncOrDevicePath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0")) return true;
  if (/^(?:\\\\|\/\/)/u.test(trimmed)) return true;
  if (/^\\\\[?.]\\/u.test(trimmed)) return true;
  return false;
}

export async function resolveSafeDroppedPaths(rawPaths: readonly unknown[]): Promise<readonly DroppedFileEntry[]> {
  if (rawPaths.length > 20) {
    throw new Error("拖入文件数量不能超过 20 个。");
  }
  const entries: DroppedFileEntry[] = [];
  for (const item of rawPaths) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || isBlockedUncOrDevicePath(trimmed)) continue;
    const resolved = resolve(trimmed);
    if (isBlockedUncOrDevicePath(resolved)) continue;
    try {
      const info = await stat(resolved);
      entries.push({
        path: resolved,
        name: basename(resolved) || resolved,
        isDirectory: info.isDirectory(),
      });
    } catch {
      // Ignore vanished or inaccessible paths.
    }
  }
  return entries;
}

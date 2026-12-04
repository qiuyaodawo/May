import { createHash } from "node:crypto";
import { McpContentError } from "./errors.js";

/** @experimental */
export const MCP_CONTENT_MAX_BYTES = 8 * 1024 * 1024;

/** @experimental */
export function assertMcpContentSize(value: unknown): void {
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > MCP_CONTENT_MAX_BYTES) {
    throw new McpContentError("MCP content exceeds the 8 MiB host limit");
  }
}

export function fingerprint(value: unknown): string {
  return createHash("sha256")
    .update(
      JSON.stringify(value, (_key, item: unknown) => {
        if (typeof item !== "object" || item === null || Array.isArray(item)) return item;
        return Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
      }),
    )
    .digest("hex");
}

export { deepFreeze as freezeTree } from "@sortedyuan/may/core";

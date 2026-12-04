import type { UiCompletion } from "@sortedyuan/ui-client";

const LOCAL_DISPLAY_COMMANDS = ["/details", "/thinking"] as const;
const QUIT_COMMANDS = new Set(["/quit", "/exit"]);

/** @experimental */
export function filterLocalCommandCompletions(prefix: string, description: string): readonly UiCompletion[] {
  const normalized = prefix.trimStart();
  if (!normalized.startsWith("/")) return [];
  return LOCAL_DISPLAY_COMMANDS.filter((value) => value.startsWith(normalized)).map((value) => ({
    value,
    label: value,
    description,
  }));
}

/** @experimental */
export function isQuitSlashCommand(input: string): boolean {
  return QUIT_COMMANDS.has(input.trim());
}

/** @experimental */
export function validateMcpHttpsUrl(rawUrl: string | undefined): URL | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

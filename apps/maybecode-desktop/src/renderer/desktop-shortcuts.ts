import type { WorkbenchHandle } from "@sortedyuan/web-ui";
import type { DesktopWorkspaceEntry } from "../shared/types.js";

export interface DesktopShortcutDeps {
  readonly getWorkbench: () => WorkbenchHandle | null;
  readonly getWorkspaces: () => readonly DesktopWorkspaceEntry[];
  readonly getActiveWorkspaceId: () => string | null;
  readonly onOpenSettings: (workspaceId?: string) => void;
  readonly onSelectWorkspace: (workspaceId: string) => void;
  readonly signal: AbortSignal;
}

/**
 * Registers global desktop keyboard shortcuts using typed `WorkbenchHandle` methods
 * instead of fragile DOM queries, cleaned up automatically via `AbortSignal`.
 */
export function bindDesktopShortcuts(deps: DesktopShortcutDeps): void {
  document.addEventListener(
    "keydown",
    (event) => {
      if (document.querySelector("dialog[open]")) return;
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      const lower = event.key.toLowerCase();

      if (event.shiftKey && lower === "d") {
        event.preventDefault();
        deps.getWorkbench()?.toggleTheme();
        return;
      }
      if (lower === ",") {
        event.preventDefault();
        deps.onOpenSettings(deps.getActiveWorkspaceId() ?? undefined);
        return;
      }
      if (!event.shiftKey && lower === "b") {
        event.preventDefault();
        deps.getWorkbench()?.toggleSidebar();
        return;
      }
      if (!event.shiftKey && lower === "i") {
        event.preventDefault();
        deps.getWorkbench()?.toggleDetails();
        return;
      }
      if (!event.shiftKey && lower === "n") {
        const activeEl = document.activeElement;
        const inEditable =
          activeEl instanceof HTMLInputElement ||
          activeEl instanceof HTMLTextAreaElement ||
          activeEl?.getAttribute("contenteditable") === "true";
        if (!inEditable) {
          event.preventDefault();
          deps.getWorkbench()?.triggerNew();
        }
        return;
      }
      if (!event.shiftKey && event.key >= "1" && event.key <= "9") {
        const idx = Number(event.key) - 1;
        const target = deps.getWorkspaces()[idx];
        if (target) {
          event.preventDefault();
          deps.onSelectWorkspace(target.id);
        }
      }
    },
    { signal: deps.signal },
  );
}

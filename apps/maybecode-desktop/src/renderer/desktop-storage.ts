import type { WebUiPreferenceStorage } from "@sortedyuan/web-ui";
import type { DesktopBridgeApi } from "../shared/types.js";

const THEME_STORAGE_KEY = "may.ui.theme.v1";

export function createDesktopUiStorage(
  bridge: DesktopBridgeApi,
  initial: Readonly<Record<string, string>>,
): WebUiPreferenceStorage {
  const cache = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string): string | null {
      return cache.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      cache.set(key, value);
      bridge.setUiState(key, value).catch(() => undefined);
    },
  };
}

export function applySavedThemeEarly(storage: WebUiPreferenceStorage): void {
  try {
    const raw = storage.getItem(THEME_STORAGE_KEY);
    const root = document.documentElement;
    root.dataset.theme = "monochrome";
    if (!raw) {
      root.dataset.mode = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
      return;
    }
    const parsed = JSON.parse(raw) as { mode?: string };
    if (parsed.mode === "dark" || parsed.mode === "light") {
      root.dataset.mode = parsed.mode;
    } else {
      root.dataset.mode = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
  } catch {
    // Ignore malformed theme state.
  }
}

import { button, element, icon, type WebUiPreferenceStorage } from "./dom.js";

export type ThemeMode = "system" | "dark" | "light";

interface ThemePreferences {
  mode: ThemeMode;
}

const STORAGE_KEY = "may.ui.theme.v1";

function readPreferences(storage?: WebUiPreferenceStorage): ThemePreferences {
  try {
    const raw = (storage ?? globalThis.localStorage)?.getItem(STORAGE_KEY);
    if (!raw) return { mode: "system" };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { mode: "system" };
    const record = parsed as Record<string, unknown>;
    const mode = record.mode === "dark" || record.mode === "light" || record.mode === "system" ? record.mode : "system";
    return { mode };
  } catch {
    return { mode: "system" };
  }
}

function writePreferences(prefs: ThemePreferences, storage?: WebUiPreferenceStorage): void {
  try {
    (storage ?? globalThis.localStorage)?.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Storage may be unavailable under restricted browser contexts.
  }
}

const MODE_ORDER: readonly ThemeMode[] = ["system", "dark", "light"];
const MODE_LABELS: Readonly<Record<ThemeMode, string>> = {
  system: "跟随系统",
  dark: "深色",
  light: "浅色",
};
const MODE_ICONS: Readonly<Record<ThemeMode, "monitor" | "moon" | "sun">> = {
  system: "monitor",
  dark: "moon",
  light: "sun",
};

export function createThemeController(storage?: WebUiPreferenceStorage) {
  const root = document.documentElement;
  const media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : undefined;
  let prefs = readPreferences(storage);
  let transitionTimer: ReturnType<typeof setTimeout> | undefined;

  function resolveMode(mode: ThemeMode): "dark" | "light" {
    if (mode === "dark" || mode === "light") return mode;
    return media?.matches ? "dark" : "light";
  }

  function apply(animate: boolean): void {
    const resolved = resolveMode(prefs.mode);
    if (animate) {
      if (transitionTimer !== undefined) clearTimeout(transitionTimer);
      root.classList.add("theme-transitioning");
      transitionTimer = setTimeout(() => {
        root.classList.remove("theme-transitioning");
        transitionTimer = undefined;
      }, 150);
    }
    root.dataset.mode = resolved;
    root.dataset.theme = "monochrome";
    updateControls();
  }

  const controller = new AbortController();
  const controls = element("div", "theme-controls");
  const toggle = () => {
    const nextIndex = (MODE_ORDER.indexOf(prefs.mode) + 1) % MODE_ORDER.length;
    const nextMode = MODE_ORDER[nextIndex] ?? "system";
    prefs = { mode: nextMode };
    writePreferences(prefs, storage);
    apply(true);
  };
  const modeButton = button("", toggle, "theme-toggle-button");

  controls.append(modeButton);

  function updateControls(): void {
    const modeLabel = MODE_LABELS[prefs.mode];
    modeButton.replaceChildren(icon(MODE_ICONS[prefs.mode]));
    modeButton.setAttribute("aria-label", `外观模式：${modeLabel}（点击切换）`);
    modeButton.title = `外观模式：${modeLabel}（点击切换）`;
  }

  media?.addEventListener(
    "change",
    () => {
      if (prefs.mode === "system") apply(false);
    },
    { signal: controller.signal },
  );
  apply(false);

  return {
    controls,
    toggle,
    getPreferences: (): ThemePreferences => ({ ...prefs }),
    setPreferences(next: Partial<ThemePreferences>, animate = true): void {
      const mode = next.mode === "dark" || next.mode === "light" || next.mode === "system" ? next.mode : prefs.mode;
      prefs = { mode };
      writePreferences(prefs, storage);
      apply(animate);
    },
    dispose(): void {
      controller.abort();
      if (transitionTimer !== undefined) {
        clearTimeout(transitionTimer);
        transitionTimer = undefined;
      }
      root.classList.remove("theme-transitioning");
    },
  };
}

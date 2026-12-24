import type { DesktopBridgeApi, DesktopWindowState } from "../shared/types.js";
import { el } from "./dom.js";

const SVG_NS = "http://www.w3.org/2000/svg";

type WindowGlyph = "minimize" | "maximize" | "restore" | "close";

function createWindowIcon(glyph: WindowGlyph): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.15");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  if (glyph === "minimize") {
    const line = document.createElementNS(SVG_NS, "path");
    line.setAttribute("d", "M2 6h8");
    svg.append(line);
  } else if (glyph === "maximize") {
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", "2");
    rect.setAttribute("y", "2");
    rect.setAttribute("width", "8");
    rect.setAttribute("height", "8");
    rect.setAttribute("rx", "1.2");
    svg.append(rect);
  } else if (glyph === "restore") {
    const back = document.createElementNS(SVG_NS, "path");
    back.setAttribute(
      "d",
      "M3.5 3.5V2.6a1.1 1.1 0 0 1 1.1-1.1h4.8a1.1 1.1 0 0 1 1.1 1.1v4.8a1.1 1.1 0 0 1-1.1 1.1H8.5",
    );
    const front = document.createElementNS(SVG_NS, "rect");
    front.setAttribute("x", "1.5");
    front.setAttribute("y", "3.5");
    front.setAttribute("width", "7");
    front.setAttribute("height", "7");
    front.setAttribute("rx", "1.1");
    svg.append(back, front);
  } else {
    const a = document.createElementNS(SVG_NS, "path");
    a.setAttribute("d", "M2.2 2.2l7.6 7.6");
    const b = document.createElementNS(SVG_NS, "path");
    b.setAttribute("d", "M9.8 2.2l-7.6 7.6");
    svg.append(a, b);
  }
  return svg;
}

export interface WindowControlsHandle {
  readonly root: HTMLElement | null;
  readonly dragStrip: HTMLElement;
  dispose(): void;
}

const DEFAULT_WINDOW_STATE: DesktopWindowState = {
  maximized: false,
  focused: true,
  fullScreen: false,
};

function createControlButton(
  action: "minimize" | "maximize" | "close",
  label: string,
  glyph: WindowGlyph,
  onClick: () => void,
): HTMLButtonElement {
  const button = el("button", `desktop-win-btn desktop-win-${action}`);
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.title = label;
  button.append(createWindowIcon(glyph));
  button.addEventListener("click", onClick);
  return button;
}

export function createWindowControls(
  bridge: DesktopBridgeApi,
  platform: string,
  initialState?: DesktopWindowState,
): WindowControlsHandle {
  const dragStrip = el("div", "desktop-titlebar-drag");
  dragStrip.setAttribute("aria-hidden", "true");

  if (platform === "darwin") {
    delete document.documentElement.dataset.customWindowControls;
    return { root: null, dragStrip, dispose: () => undefined };
  }

  document.documentElement.dataset.customWindowControls = "true";

  const root = el("div", "desktop-window-controls");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "窗口控制");

  const runAction = (action: "minimize" | "maximize" | "close") => {
    bridge.windowAction(action).catch(() => undefined);
  };

  const minimizeBtn = createControlButton("minimize", "最小化窗口", "minimize", () => runAction("minimize"));
  const maximizeBtn = createControlButton("maximize", "最大化窗口", "maximize", () => runAction("maximize"));
  const closeBtn = createControlButton("close", "关闭窗口", "close", () => runAction("close"));
  root.append(minimizeBtn, maximizeBtn, closeBtn);

  let currentMaximized: boolean | null = null;
  const applyState = (state: DesktopWindowState) => {
    const doc = document.documentElement;
    doc.dataset.windowMaximized = String(state.maximized);
    doc.dataset.windowFocused = String(state.focused);
    doc.dataset.windowFullscreen = String(state.fullScreen);
    root.hidden = state.fullScreen;
    if (currentMaximized !== state.maximized) {
      currentMaximized = state.maximized;
      const label = state.maximized ? "还原窗口" : "最大化窗口";
      maximizeBtn.setAttribute("aria-label", label);
      maximizeBtn.title = label;
      maximizeBtn.replaceChildren(createWindowIcon(state.maximized ? "restore" : "maximize"));
    }
  };

  applyState(initialState ?? DEFAULT_WINDOW_STATE);
  const unsubscribe = bridge.onWindowStateChange?.(applyState);

  return {
    root,
    dragStrip,
    dispose() {
      unsubscribe?.();
    },
  };
}

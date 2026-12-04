import { element } from "../dom.js";

/** @experimental */
export type StatusPillTone = "neutral" | "ok" | "warning" | "danger";

/**
 * Monochrome status pill primitive following DESIGN.md semantic tone whitelist.
 * @experimental
 */
export function createStatusPill(
  label: string,
  tone: StatusPillTone = "neutral",
  className = "gateway-status-pill",
): HTMLSpanElement {
  const toneClass = tone === "neutral" ? "" : ` tone-${tone}`;
  const pill = element("span", `${className}${toneClass}`.trim(), label);
  pill.dataset.tone = tone;
  return pill;
}

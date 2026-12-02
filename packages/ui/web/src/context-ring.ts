import type { UiContextUsage } from "@sortedyuan/ui-client";
import { element } from "./dom.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const SIZE = 18;
const STROKE = 2;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(Math.round(count));
}

function formatCostUsd(cost: number): string {
  if (!Number.isFinite(cost) || cost < 0) return "";
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(2)}`;
}

export function createContextRing() {
  const root = element("div", "context-ring");
  root.hidden = true;
  root.setAttribute("role", "status");

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(SIZE));
  svg.setAttribute("height", String(SIZE));
  svg.setAttribute("viewBox", `0 0 ${SIZE} ${SIZE}`);
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("context-ring-svg");

  const track = document.createElementNS(SVG_NS, "circle");
  track.setAttribute("cx", String(SIZE / 2));
  track.setAttribute("cy", String(SIZE / 2));
  track.setAttribute("r", String(RADIUS));
  track.setAttribute("fill", "none");
  track.setAttribute("stroke-width", String(STROKE));
  track.classList.add("context-ring-track");

  const arc = document.createElementNS(SVG_NS, "circle");
  arc.setAttribute("cx", String(SIZE / 2));
  arc.setAttribute("cy", String(SIZE / 2));
  arc.setAttribute("r", String(RADIUS));
  arc.setAttribute("fill", "none");
  arc.setAttribute("stroke-width", String(STROKE));
  arc.setAttribute("stroke-linecap", "round");
  arc.classList.add("context-ring-arc");

  svg.append(track, arc);
  const label = element("span", "context-ring-label");
  const costLabel = element("span", "context-ring-cost");
  costLabel.hidden = true;
  root.append(svg, label, costLabel);

  return {
    root,
    update(usage: UiContextUsage | undefined): void {
      if (
        !usage ||
        (usage.percent === undefined &&
          usage.usedTokens === undefined &&
          usage.estimatedCostUsd === undefined &&
          !usage.compacting)
      ) {
        root.hidden = true;
        return;
      }
      root.hidden = false;
      const compacting = usage.compacting === true;
      root.classList.toggle("compacting", compacting);

      const formattedCost = usage.estimatedCostUsd !== undefined ? formatCostUsd(usage.estimatedCostUsd) : "";
      costLabel.textContent = formattedCost;
      costLabel.hidden = !formattedCost;

      const percent =
        usage.percent !== undefined
          ? Math.max(0, Math.min(100, usage.percent))
          : usage.usedTokens !== undefined && usage.maxTokens && usage.maxTokens > 0
            ? Math.max(0, Math.min(100, (usage.usedTokens / usage.maxTokens) * 100))
            : undefined;

      if (compacting) {
        arc.setAttribute("stroke-dasharray", `${(CIRCUMFERENCE * 0.32).toFixed(2)} ${CIRCUMFERENCE.toFixed(2)}`);
        arc.setAttribute("stroke-dashoffset", "0");
        root.dataset.level = "warn";
        label.textContent = "压缩中";
        const tip = "正在压缩上下文…";
        root.title = tip;
        root.setAttribute("aria-label", tip);
        return;
      }

      const costSuffix = formattedCost ? ` · 预估费用 ${formattedCost}` : "";
      if (percent !== undefined) {
        const offset = CIRCUMFERENCE * (1 - percent / 100);
        arc.setAttribute("stroke-dasharray", CIRCUMFERENCE.toFixed(2));
        arc.setAttribute("stroke-dashoffset", offset.toFixed(2));
        root.dataset.level = percent >= 88 ? "danger" : percent >= 70 ? "warn" : "normal";
        const rounded = Math.round(percent);
        label.textContent = `${rounded}%`;
        const detail =
          (usage.usedTokens !== undefined && usage.maxTokens !== undefined
            ? `上下文用量：${rounded}%（${formatTokens(usage.usedTokens)} / ${formatTokens(usage.maxTokens)} tokens）`
            : `上下文用量：${rounded}%`) + costSuffix;
        root.title = detail;
        root.setAttribute("aria-label", detail);
      } else if (usage.usedTokens !== undefined) {
        arc.setAttribute("stroke-dasharray", `${(CIRCUMFERENCE * 0.25).toFixed(2)} ${CIRCUMFERENCE.toFixed(2)}`);
        arc.setAttribute("stroke-dashoffset", "0");
        root.dataset.level = "normal";
        const formatted = formatTokens(usage.usedTokens);
        label.textContent = formatted;
        const detail = `当前上下文约 ${formatted} tokens${costSuffix}`;
        root.title = detail;
        root.setAttribute("aria-label", detail);
      } else if (formattedCost) {
        arc.setAttribute("stroke-dasharray", `${(CIRCUMFERENCE * 0.12).toFixed(2)} ${CIRCUMFERENCE.toFixed(2)}`);
        arc.setAttribute("stroke-dashoffset", "0");
        root.dataset.level = "normal";
        label.textContent = "";
        const detail = `预估费用 ${formattedCost}`;
        root.title = detail;
        root.setAttribute("aria-label", detail);
      }
    },
  };
}

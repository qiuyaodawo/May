import type { UiBlock, UiClient, UiClientState, UiForkPoint } from "@sortedyuan/ui-client";
import { button, element, icon, transcriptBlock, type WebUiExtensions } from "./components.js";

const preview = (text: string, limit: number) =>
  text.length > limit ? text.slice(0, limit) + "\n…（预览已截断，完整内容见详情）" : text;

export interface BlockNodeEntry {
  readonly signature: string;
  readonly node: HTMLElement;
  readonly contextKey: string;
  readonly forkButton?: { readonly button: HTMLButtonElement; readonly available: boolean };
  readonly changesButton?: HTMLButtonElement;
}

export interface RenderBlockNodeParams {
  readonly block: UiBlock;
  readonly signature: string;
  readonly blockContextKey: string;
  readonly point: UiForkPoint | undefined;
  readonly state: UiClientState;
  readonly client: UiClient;
  readonly extensions: WebUiExtensions;
  readonly inspect: (block: UiBlock) => void;
  readonly versions?: { fork(point: UiForkPoint): void; changes(runId: string): void };
  readonly toolOpen: Map<string, boolean>;
  readonly defaultExpanded: boolean;
  readonly nodes: Map<string, BlockNodeEntry>;
  readonly onSummaryClick: () => void;
}

export function buildBlockNodeEntry(params: RenderBlockNodeParams): BlockNodeEntry {
  const { block, signature, blockContextKey, point, state, client, extensions, inspect, versions } = params;
  const { presentation: _presentation, ...withoutPresentation } = block;
  const compact: UiBlock =
    block.kind === "tool"
      ? {
          ...withoutPresentation,
          input: preview(block.input ?? "", 400),
          text: preview(block.text, 800),
          ...(block.diagnostic
            ? { diagnostic: { ...block.diagnostic, message: preview(block.diagnostic.message, 800) } }
            : {}),
        }
      : block;

  const node = transcriptBlock(compact, block.kind === "tool" ? {} : extensions, {
    state,
    command: client.command.bind(client),
    readMedia: client.readMedia.bind(client),
  });

  let forkButton: { readonly button: HTMLButtonElement; readonly available: boolean } | undefined;
  let changesButton: HTMLButtonElement | undefined;
  if (point && versions) {
    const footer = element("div", "reply-version-actions");
    if (point.branch || point.commit) {
      footer.append(
        element("span", "checkpoint-version", [point.branch, point.commit?.slice(0, 12)].filter(Boolean).join(" · ")),
      );
    }
    const fork = button("创建分支", () => versions.fork(point), "text-button");
    fork.title = point.reason ?? "从这次完整回复继续";
    forkButton = { button: fork, available: point.available };
    footer.append(fork);
    const changes = button("本轮文件变化", () => versions.changes(point.runId), "text-button");
    changesButton = changes;
    footer.append(changes);
    node.append(footer);
  }

  if (block.kind === "tool") {
    const details = node.querySelector("details");
    if (details) {
      details.open = params.toolOpen.get(block.id) ?? params.defaultExpanded;
      details.addEventListener("toggle", () => {
        if (details.isConnected && params.nodes.get(block.id)?.node === node) {
          params.toolOpen.set(block.id, details.open);
        }
      });
      const summary = details.querySelector("summary");
      if (summary) summary.addEventListener("click", params.onSummaryClick);
    }
  }

  if (block.kind === "tool" || block.kind === "assistant" || block.text.length > 1200 || block.diagnostic) {
    const label = `查看 ${block.title ?? (block.kind === "tool" ? "工具" : block.kind === "assistant" ? "回答" : "记录")} 详情`;
    const action =
      block.kind === "tool"
        ? button("", () => inspect(block), "icon-button inspect-tool")
        : button("查看详情", () => inspect(block), "text-button inspect-tool message-action-btn");
    if (block.kind === "tool") {
      action.append(icon("panel"));
      action.title = "查看详情";
    }
    action.setAttribute("aria-label", label);
    const actionsRow = block.kind === "assistant" ? node.querySelector(".message-actions") : null;
    if (actionsRow) actionsRow.append(action);
    else node.append(action);
  }

  return {
    signature,
    node,
    contextKey: blockContextKey,
    ...(forkButton ? { forkButton } : {}),
    ...(changesButton ? { changesButton } : {}),
  };
}

import type { UiBlock, UiInteraction, UiPanel, UiDiagnostic } from "@sortedyuan/ui-client";
import {
  button,
  element,
  extensionContent,
  icon,
  statusLabel,
  type WebUiContext,
  type WebUiExtensions,
  type WebUiRenderer,
} from "./dom.js";
import { markdown } from "./markdown.js";
import { renderToolCard } from "./tool-card.js";

export {
  button,
  element,
  extensionContent,
  icon,
  statusLabel,
  type WebUiContext,
  type WebUiExtensions,
  type WebUiRenderer,
};

function safeHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.username || parsed.password) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function openImageLightbox(src: string, alt: string): HTMLDialogElement {
  const dialog = element("dialog", "workspace-dialog image-lightbox-dialog");
  dialog.setAttribute("aria-label", "原图预览");
  const header = element("div", "image-lightbox-header");
  header.append(
    element("span", "image-lightbox-title", "原图预览"),
    button("关闭", () => dialog.close(), "text-button"),
  );
  const body = element("div", "image-lightbox-body");
  const full = element("img", "image-lightbox-img");
  full.src = src;
  full.alt = alt;
  body.append(full);
  dialog.append(header, body);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

function messageContent(block: UiBlock, context?: WebUiContext): HTMLElement {
  const root = element("div", "message-content");
  const isStreaming = block.status === "streaming";
  for (const part of block.content ?? [{ type: "text", text: block.text }]) {
    if (part.type === "text") {
      root.append(markdown(part.text, isStreaming ? { streaming: true } : undefined));
      continue;
    }
    const attachment = part.image;
    if (!customElements.get("may-image"))
      customElements.define(
        "may-image",
        class extends HTMLElement {
          load?: (signal: AbortSignal) => Promise<Blob>;
          private controller?: AbortController;
          private url: string | undefined;
          private lightbox: HTMLDialogElement | undefined;
          connectedCallback() {
            if (!this.load) return;
            const controller = new AbortController();
            this.controller = controller;
            this.textContent = "正在读取图片…";
            void this.load(controller.signal).then(
              (blob) => {
                if (controller.signal.aborted) return;
                this.url = URL.createObjectURL(blob);
                const objectUrl = this.url;
                const image = element("img", "reply-image");
                image.src = objectUrl;
                image.alt = "回复中的图片";
                const open = button(
                  "查看原图",
                  () => {
                    this.lightbox?.close();
                    this.lightbox = openImageLightbox(objectUrl, "回复中的原图");
                  },
                  "text-button",
                );
                const save = element("a", "text-button", "下载图片");
                save.href = objectUrl;
                save.download = `image.${blob.type.slice(6)}`;
                this.replaceChildren(image, open, document.createTextNode(" · "), save);
              },
              (error) => {
                if (!controller.signal.aborted)
                  this.textContent = error instanceof Error ? error.message : "图片读取失败。";
              },
            );
          }
          disconnectedCallback() {
            this.controller?.abort();
            this.lightbox?.close();
            this.lightbox = undefined;
            if (this.url) URL.revokeObjectURL(this.url);
            this.url = undefined;
          }
        },
      );
    if (attachment.url) {
      const safeUrl = safeHttpUrl(attachment.url);
      if (!safeUrl) {
        root.append(element("p", "", "图片链接无效（仅支持不含凭据的 HTTP/HTTPS 地址）。"));
        continue;
      }
      const image = element("img", "reply-image");
      image.src = safeUrl;
      image.alt = "回复中的图片";
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      root.append(image);
      const link = element("a", "text-button", "打开图片链接");
      link.href = safeUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      root.append(link);
    } else if (context?.readMedia) {
      const readMedia = context.readMedia;
      const image = document.createElement("may-image") as HTMLElement & {
        load: (signal: AbortSignal) => Promise<Blob>;
      };
      image.load = (signal) => readMedia(attachment.id, signal);
      root.append(image);
    } else root.append(element("p", "", `图片 ${attachment.id}：当前宿主未提供媒体读取接口。`));
  }
  return root;
}

function statusBadge(status: string): HTMLElement {
  return element("span", `status ${status}`, statusLabel(status));
}
function appendDiagnostic(
  root: HTMLElement,
  value: UiDiagnostic,
  extensions: WebUiExtensions,
  context?: WebUiContext,
): void {
  const section = element("section", "diagnostic");
  section.append(element("h4", "", "错误详情"));
  if (value.code) section.append(element("code", "error-code", value.code));
  section.append(element("pre", "tool-content", value.message));
  const custom = value.code ? extensionContent(extensions.diagnostics?.[value.code], value, context) : null;
  if (custom) section.append(custom);
  root.append(section);
}
const statusHint = (status?: string) =>
  status === "unknown"
    ? "缺少可确认的执行结果；操作可能已产生影响。请在宿主中核对，不要直接重跑。"
    : status === "interrupted"
      ? "已显示的部分内容不代表完整结果。"
      : status === "not-started"
        ? "宿主记录此调用未执行。"
        : "";

function copyWithFeedback(
  text: string,
  target: HTMLButtonElement,
  onSuccess: () => void,
  onFailure: () => void,
  onReset: () => void,
): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const resetLater = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (target.isConnected) onReset();
    }, 1_500);
  };
  if (!navigator.clipboard?.writeText) {
    onFailure();
    resetLater();
    return;
  }
  navigator.clipboard.writeText(text).then(
    () => {
      onSuccess();
      resetLater();
    },
    () => {
      onFailure();
      resetLater();
    },
  );
}

/** @experimental */
export function transcriptBlock(block: UiBlock, extensions: WebUiExtensions = {}, context?: WebUiContext): HTMLElement {
  const article = element("article", `message message-${block.kind}`);
  article.dataset.id = block.id;
  if (block.kind === "user") {
    const bubble = element("div", "user-bubble");
    bubble.append(messageContent(block, context));
    article.append(bubble);
    if (block.text) {
      const actions = element("div", "message-actions message-actions-user");
      const copy = button(
        "",
        () => {
          copyWithFeedback(
            block.text,
            copy,
            () => {
              copy.replaceChildren(icon("check"));
              copy.title = "已复制";
              copy.setAttribute("aria-label", "已复制");
            },
            () => {
              copy.replaceChildren(icon("close"));
              copy.title = "复制失败";
              copy.setAttribute("aria-label", "复制失败");
            },
            () => {
              copy.replaceChildren(icon("copy"));
              copy.title = "复制";
              copy.setAttribute("aria-label", "复制消息");
            },
          );
        },
        "text-button message-action-btn",
      );
      copy.append(icon("copy"));
      copy.title = "复制";
      copy.setAttribute("aria-label", "复制消息");
      actions.append(copy);
      article.append(actions);
    }
    return article;
  }
  if (block.kind === "notice") {
    const notice = element("div", `notice ${block.status ?? ""}`);
    if (block.status) notice.append(statusBadge(block.status));
    notice.append(element("p", "", block.text));
    if (block.diagnostic) appendDiagnostic(notice, block.diagnostic, extensions, context);
    article.append(notice);
    return article;
  }
  if (block.kind === "tool") {
    article.append(
      renderToolCard(block, extensions, context, {
        statusHint,
        appendDiagnostic,
        messageContent,
      }),
    );
    return article;
  }
  if (block.reasoning) {
    const reasoning = element("details", "reasoning");
    const reasoningSummary = element("summary");
    reasoningSummary.append(element("span", "", "思考过程"), icon("expand"));
    reasoning.append(reasoningSummary, element("div", "reasoning-text", block.reasoning));
    article.append(reasoning);
  }
  if (block.content?.length || block.text) article.append(messageContent(block, context));
  if (block.status === "streaming") article.append(element("span", "streaming-indicator", "生成中…"));
  else {
    if (block.status && block.status !== "completed")
      article.append(statusBadge(block.status), element("p", "state-hint", statusHint(block.status)));
    if (block.text) {
      const actions = element("div", "message-actions");
      const copy = button(
        "复制回答",
        () => {
          copyWithFeedback(
            block.text,
            copy,
            () => {
              copy.textContent = "已复制";
            },
            () => {
              copy.textContent = "复制失败";
            },
            () => {
              copy.textContent = "复制回答";
            },
          );
        },
        "text-button copy-answer message-action-btn",
      );
      actions.append(copy);
      article.append(actions);
    }
  }
  if (block.diagnostic) appendDiagnostic(article, block.diagnostic, extensions, context);
  return article;
}

/** @experimental */
export function approvalCard(
  interaction: UiInteraction,
  decide: (value: string, feedback?: string) => void,
  disabled: boolean,
  extensions: WebUiExtensions = {},
  context?: WebUiContext,
): HTMLElement {
  const section = element("section", "approval-card");
  section.setAttribute("aria-label", interaction.title);
  const header = element("div", "approval-card-header");
  const heading = element("h3");
  heading.append(element("span", "approval-dot"), document.createTextNode(interaction.title));
  header.append(heading);
  if (interaction.toolName) header.append(element("span", "approval-tool-label", interaction.toolName));
  section.append(header, element("pre", "tool-content", interaction.detail));
  const custom = extensionContent(extensions.approvalDetails?.[interaction.toolName], interaction, context);
  if (custom) section.append(custom);
  const hasDeny = interaction.choices.some((choice) => choice.value === "deny");
  let feedbackInput: HTMLInputElement | undefined;
  if (hasDeny) {
    const feedbackRow = element("div", "approval-feedback-row");
    feedbackInput = element("input", "approval-feedback-input");
    feedbackInput.type = "text";
    feedbackInput.maxLength = 1000;
    feedbackInput.disabled = disabled;
    feedbackInput.placeholder = "可选：拒绝时附带说明，告知 Agent 应如何调整…";
    feedbackInput.setAttribute("aria-label", "拒绝原因说明");
    feedbackInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing && !disabled) {
        event.preventDefault();
        const reason = feedbackInput?.value.trim() ?? "";
        decide("deny", reason || undefined);
      }
    });
    feedbackRow.append(feedbackInput);
    section.append(feedbackRow);
  }
  const actions = element("div", "approval-actions");
  for (const choice of interaction.choices) {
    const tone = choice.value === "allow" ? "button primary" : choice.value === "deny" ? "button danger" : "button";
    const b = button(
      choice.label,
      () => {
        const reason = choice.value === "deny" ? feedbackInput?.value.trim() || undefined : undefined;
        decide(choice.value, reason);
      },
      tone,
    );
    b.disabled = disabled;
    actions.append(b);
  }
  section.append(actions);
  return section;
}
function isMonoDetailValue(value: string): boolean {
  return /[/\\]|^session_|^[a-z0-9_-]{20,}$/iu.test(value.trim());
}

/** @experimental */
export function detailPanel(panel: UiPanel): HTMLElement {
  const section = element("section", "detail-section");
  section.append(element("h3", "", panel.title));
  const list = element("dl");
  for (const field of panel.fields) {
    const dt = element("dt", "", field.label);
    const dd = element("dd", isMonoDetailValue(field.value) ? "detail-value-mono" : "", field.value);
    dd.title = field.value;
    list.append(dt, dd);
  }
  section.append(list);
  return section;
}

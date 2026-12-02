import {
  COMPOSER_ATTACH_IMAGES_EVENT,
  MAX_COMPOSER_IMAGE_BYTES,
  type WebUiAttachmentProvider,
} from "@sortedyuan/web-ui";
import type { DesktopBridgeApi, DroppedFileEntry } from "../shared/types.js";
import { el, svgIcon } from "./dom.js";

const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export interface DropFilesController {
  readonly overlay: HTMLElement;
  readonly provider: WebUiAttachmentProvider;
  bindWorkbench(container: HTMLElement | null): void;
  dispose(): void;
}

function formatMentionPath(filePath: string): string {
  return /\s/u.test(filePath) ? `@"${filePath}"` : `@${filePath}`;
}

export function createDropFilesController(bridge: DesktopBridgeApi): DropFilesController {
  const overlay = el("div", "drop-overlay");
  overlay.hidden = true;
  const overlayCard = el("div", "drop-overlay-card");
  overlayCard.append(
    svgIcon("folder", 28),
    el("div", "drop-overlay-title", "释放以添加文件引用或图片附件"),
    el("div", "drop-overlay-sub", "代码文件将作为 @路径 引用，图片将作为视觉附件添加到输入框"),
  );
  overlay.append(overlayCard);

  const chipBar = el("div", "drop-chip-bar");
  chipBar.hidden = true;
  const chipList = el("div", "drop-chip-list");
  const chipNotice = el("div", "drop-chip-notice");
  chipNotice.hidden = true;
  chipBar.append(chipList, chipNotice);

  let attached: DroppedFileEntry[] = [];
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let dragDepth = 0;
  let bindGeneration = 0;
  let boundForm: HTMLFormElement | null = null;
  let boundTextarea: HTMLTextAreaElement | null = null;
  const listeners = new Set<() => void>();

  const notifyListeners = () => {
    for (const listener of listeners) listener();
  };

  const showNotice = (text: string) => {
    chipNotice.textContent = text;
    chipNotice.hidden = false;
    chipBar.hidden = false;
    if (noticeTimer !== undefined) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      noticeTimer = undefined;
      chipNotice.hidden = true;
      chipNotice.textContent = "";
      if (attached.length === 0) chipBar.hidden = true;
    }, 3500);
  };

  const renderChips = () => {
    chipList.replaceChildren();
    for (const entry of attached) {
      const chip = el("span", "drop-chip");
      chip.title = entry.path;
      chip.append(svgIcon(entry.isDirectory ? "folder" : "file", 13), el("span", "drop-chip-name", entry.name));
      const remove = el("button", "drop-chip-remove");
      remove.type = "button";
      remove.setAttribute("aria-label", `移除引用 ${entry.name}`);
      remove.append(svgIcon("close", 12));
      remove.addEventListener("click", () => {
        attached = attached.filter((item) => item.path !== entry.path);
        renderChips();
        notifyListeners();
      });
      chip.append(remove);
      chipList.append(chip);
    }
    chipBar.hidden = attached.length === 0 && chipNotice.hidden;
  };

  const unbindForm = () => {
    boundForm = null;
    boundTextarea = null;
    if (chipBar.parentElement) chipBar.remove();
  };

  const hasFilePayload = (event: DragEvent): boolean => {
    const types = event.dataTransfer?.types;
    return Boolean(types && Array.from(types).includes("Files"));
  };

  const onDragEnter = (event: DragEvent) => {
    if (!boundForm || !hasFilePayload(event)) return;
    event.preventDefault();
    dragDepth += 1;
    overlay.hidden = false;
  };

  const onDragOver = (event: DragEvent) => {
    if (!boundForm || !hasFilePayload(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };

  const onDragLeave = (event: DragEvent) => {
    if (!boundForm || !hasFilePayload(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) overlay.hidden = true;
  };

  const onDrop = (event: DragEvent) => {
    if (!boundForm || !hasFilePayload(event)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepth = 0;
    overlay.hidden = true;

    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) return;

    const nonImagePaths: string[] = [];
    const validImages: File[] = [];
    let rejectedImages = 0;

    for (const file of files) {
      if (file.type.startsWith("image/")) {
        if (
          ALLOWED_IMAGE_MIMES.has(file.type.toLowerCase()) &&
          file.size > 0 &&
          file.size <= MAX_COMPOSER_IMAGE_BYTES
        ) {
          validImages.push(file);
        } else {
          rejectedImages += 1;
        }
        continue;
      }
      let resolvedPath = "";
      try {
        resolvedPath = bridge.getPathForFile(file);
      } catch {
        resolvedPath = "";
      }
      if (resolvedPath) nonImagePaths.push(resolvedPath);
    }

    if (validImages.length > 0) {
      boundForm.dispatchEvent(new CustomEvent(COMPOSER_ATTACH_IMAGES_EVENT, { detail: { files: validImages } }));
      boundTextarea?.focus();
    }
    if (rejectedImages > 0) {
      showNotice("部分图片超过 3 MB 或格式不受支持（仅支持 PNG/JPEG/WebP/GIF），已跳过。");
    }
    if (nonImagePaths.length === 0) return;

    const generation = bindGeneration;
    bridge
      .resolveDroppedPaths(nonImagePaths.slice(0, 20))
      .then((entries) => {
        if (generation !== bindGeneration) return;
        const seen = new Set(attached.map((item) => item.path));
        for (const entry of entries) {
          if (seen.has(entry.path)) continue;
          seen.add(entry.path);
          attached.push(entry);
        }
        renderChips();
        notifyListeners();
        if (boundTextarea) {
          if (!boundTextarea.value.trim() && attached.length > 0) {
            boundTextarea.placeholder = "直接发送引用，或输入你的问题…";
          }
          boundTextarea.focus();
        }
      })
      .catch(() => {
        if (generation !== bindGeneration) return;
        showNotice("无法读取拖入文件的本地路径。");
      });
  };

  window.addEventListener("dragenter", onDragEnter);
  window.addEventListener("dragover", onDragOver);
  window.addEventListener("dragleave", onDragLeave);
  window.addEventListener("drop", onDrop, true);

  const provider: WebUiAttachmentProvider = {
    hasAttachments: () => attached.length > 0,
    captureSubmission: () => {
      if (attached.length === 0) return null;
      const capturedGeneration = bindGeneration;
      const capturedEntries = new Set<DroppedFileEntry>(attached);
      const prefix = attached.map((entry) => formatMentionPath(entry.path)).join("\n");
      return {
        prefix,
        commit: () => {
          if (capturedGeneration !== bindGeneration) return;
          const next = attached.filter((entry) => !capturedEntries.has(entry));
          if (next.length === attached.length) return;
          attached = next;
          renderChips();
          notifyListeners();
        },
      };
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  return {
    overlay,
    provider,
    bindWorkbench(container) {
      bindGeneration += 1;
      unbindForm();
      attached = [];
      chipNotice.hidden = true;
      renderChips();
      notifyListeners();
      if (!container) return;
      const form = container.querySelector<HTMLFormElement>("form.composer");
      const textarea = form?.querySelector<HTMLTextAreaElement>("textarea") ?? null;
      if (!form || !textarea) return;
      boundForm = form;
      boundTextarea = textarea;
      form.insertBefore(chipBar, textarea);
    },
    dispose() {
      bindGeneration += 1;
      unbindForm();
      listeners.clear();
      if (noticeTimer !== undefined) clearTimeout(noticeTimer);
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop, true);
    },
  };
}

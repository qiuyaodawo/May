import type { UiImageAttachmentInput } from "@sortedyuan/ui-client";
import { element, icon } from "./dom.js";

/** @experimental */
export const MAX_COMPOSER_IMAGES = 4;
/** @experimental */
export const MAX_COMPOSER_IMAGE_BYTES = 3 * 1024 * 1024;
/** @experimental */
export const COMPOSER_ATTACH_IMAGES_EVENT = "may:attach-images";

const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

interface PendingImageEntry {
  readonly id: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly data: string;
  readonly previewUrl: string;
}

function readFileAsBase64(file: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败。"));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      if (comma < 0) {
        reject(new Error("图片编码格式无效。"));
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

export interface ComposerImageManager {
  readonly chipBar: HTMLElement;
  readonly pickerInput: HTMLInputElement;
  readonly pickerButton: HTMLButtonElement;
  hasImages(): boolean;
  addFiles(files: readonly File[]): Promise<void>;
  clear(): void;
  captureSubmission(): { readonly attachments: readonly UiImageAttachmentInput[]; readonly commit: () => void } | null;
  setDisabled(disabled: boolean): void;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

export function createComposerImageManager(): ComposerImageManager {
  const chipBar = element("div", "image-chip-bar");
  chipBar.hidden = true;
  chipBar.setAttribute("aria-label", "待发送的图片附件");

  const chipList = element("div", "image-chip-list");
  const notice = element("div", "image-chip-notice");
  notice.hidden = true;
  notice.setAttribute("role", "status");
  chipBar.append(chipList, notice);

  const pickerInput = element("input");
  pickerInput.type = "file";
  pickerInput.accept = "image/png,image/jpeg,image/webp,image/gif";
  pickerInput.multiple = true;
  pickerInput.hidden = true;
  pickerInput.setAttribute("aria-label", "选择图片附件");

  const pickerButton = element("button", "icon-button composer-attach-btn");
  pickerButton.type = "button";
  pickerButton.setAttribute("aria-label", "附加图片");
  pickerButton.title = "附加图片（支持粘贴或拖拽 PNG/JPEG/WebP/GIF）";
  pickerButton.append(icon("image"));

  let entries: PendingImageEntry[] = [];
  let seq = 0;
  let generation = 0;
  let pendingCount = 0;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const showNotice = (message: string) => {
    notice.textContent = message;
    notice.hidden = false;
    chipBar.hidden = false;
    if (noticeTimer !== undefined) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      noticeTimer = undefined;
      notice.hidden = true;
      notice.textContent = "";
      if (entries.length === 0) chipBar.hidden = true;
    }, 3500);
  };

  const render = () => {
    chipList.replaceChildren();
    for (const entry of entries) {
      const chip = element("div", "image-chip");
      const thumb = element("img", "image-chip-thumb");
      thumb.src = entry.previewUrl;
      thumb.alt = entry.filename;

      const name = element("span", "image-chip-name", entry.filename);
      name.title = entry.filename;

      const remove = element("button", "image-chip-remove");
      remove.type = "button";
      remove.setAttribute("aria-label", `移除图片 ${entry.filename}`);
      remove.append(icon("close"));
      remove.addEventListener("click", () => {
        entries = entries.filter((item) => item.id !== entry.id);
        URL.revokeObjectURL(entry.previewUrl);
        render();
        notify();
      });

      chip.append(thumb, name, remove);
      chipList.append(chip);
    }
    chipBar.hidden = entries.length === 0 && notice.hidden;
  };

  const clear = () => {
    generation += 1;
    pendingCount = 0;
    for (const item of entries) URL.revokeObjectURL(item.previewUrl);
    entries = [];
    render();
    notify();
  };

  const addFiles = async (files: readonly File[]): Promise<void> => {
    if (disposed || files.length === 0) return;
    const batchGeneration = generation;
    let rejectedType = 0;
    let rejectedSize = 0;
    let rejectedCap = 0;

    for (const file of files) {
      const mimeType = file.type.toLowerCase();
      if (!ALLOWED_IMAGE_TYPES.has(mimeType)) {
        rejectedType += 1;
        continue;
      }
      if (file.size <= 0 || file.size > MAX_COMPOSER_IMAGE_BYTES) {
        rejectedSize += 1;
        continue;
      }
      if (entries.length + pendingCount >= MAX_COMPOSER_IMAGES) {
        rejectedCap += 1;
        continue;
      }
      pendingCount += 1;
      try {
        const data = await readFileAsBase64(file);
        if (disposed || generation !== batchGeneration) return;
        const previewUrl = URL.createObjectURL(file);
        entries = [
          ...entries,
          {
            id: `img-${++seq}`,
            filename: file.name || `image-${seq}.${mimeType.slice(6)}`,
            mimeType,
            data,
            previewUrl,
          },
        ];
      } catch {
        rejectedType += 1;
      } finally {
        if (generation === batchGeneration) pendingCount = Math.max(0, pendingCount - 1);
      }
    }

    render();
    notify();

    if (rejectedCap > 0) {
      showNotice(`最多附加 ${MAX_COMPOSER_IMAGES} 张图片，已忽略超出部分。`);
    } else if (rejectedSize > 0) {
      showNotice("单张图片不能超过 3 MB，已跳过过大文件。");
    } else if (rejectedType > 0) {
      showNotice("仅支持 PNG、JPEG、WebP、GIF 图片格式。");
    }
  };

  pickerButton.addEventListener("click", () => {
    if (!pickerButton.disabled) pickerInput.click();
  });

  pickerInput.addEventListener("change", () => {
    const selected = Array.from(pickerInput.files ?? []);
    pickerInput.value = "";
    if (selected.length > 0) {
      addFiles(selected).catch(() => undefined);
    }
  });

  return {
    chipBar,
    pickerInput,
    pickerButton,
    hasImages: () => entries.length > 0,
    addFiles,
    clear,
    captureSubmission() {
      if (entries.length === 0) return null;
      const captured = entries;
      const capturedIds = new Set(captured.map((item) => item.id));
      const attachments: UiImageAttachmentInput[] = captured.map((item) => ({
        data: item.data,
        mimeType: item.mimeType,
        filename: item.filename,
      }));
      return {
        attachments,
        commit: () => {
          for (const item of captured) URL.revokeObjectURL(item.previewUrl);
          entries = entries.filter((item) => !capturedIds.has(item.id));
          render();
          notify();
        },
      };
    },
    setDisabled(disabled: boolean) {
      pickerButton.disabled = disabled;
      pickerInput.disabled = disabled;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      if (noticeTimer !== undefined) clearTimeout(noticeTimer);
      for (const item of entries) URL.revokeObjectURL(item.previewUrl);
      entries = [];
      listeners.clear();
    },
  };
}

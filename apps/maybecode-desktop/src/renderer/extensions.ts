import { changePreviewRenderer, type WebUiExtensions } from "@sortedyuan/web-ui";

/**
 * Shared browser-safe extensions directly supplied from `@sortedyuan/web-ui`.
 * Keeps change-preview rendering available regardless of how `maybecode` is installed or spawned.
 */
export const extensions: WebUiExtensions = {
  presentations: {
    "maybecode.change-preview": {
      1: changePreviewRenderer,
    },
  },
};

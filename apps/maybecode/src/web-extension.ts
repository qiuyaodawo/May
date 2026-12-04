import { changePreviewRenderer, type WebUiExtensions } from "@sortedyuan/web-ui";

/** Trusted browser-only product extension. No filesystem or runtime objects reach this module. */
export const extensions: WebUiExtensions = {
  presentations: {
    "may.change-preview": {
      1: changePreviewRenderer,
    },
    "maybecode.change-preview": {
      1: changePreviewRenderer,
    },
  },
};

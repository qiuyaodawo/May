import { changePreviewRenderer, type WebUiExtensions } from "@sortedyuan/web-ui";

/** Trusted browser-only product extension. No filesystem or runtime objects reach this module. */
export const extensions: WebUiExtensions = {
  presentations: {
    "maybecode.change-preview": {
      1: changePreviewRenderer,
    },
  },
};

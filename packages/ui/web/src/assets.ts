import { readFile } from "node:fs/promises";
import type { UiAssets } from "@sortedyuan/ui-client/server";
import { icons } from "./icons.js";

/**
 * Native ES modules, no CDN, runtime transpilation, inline scripts or application imports.
 * @experimental
 */
export async function webUiAssets(
  title: string,
  kind: "session" | "task",
  options: { readonly extensionModule?: string; readonly browserLogin?: boolean } = {},
): Promise<UiAssets> {
  const escaped = title.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!,
  );
  const assets = new Map<string, { type: string; body: string }>();
  assets.set("/", {
    type: "text/html; charset=utf-8",
    body: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escaped} · May ${kind === "task" ? "任务工作台" : "工作台"}</title><link rel="stylesheet" href="/app.css"><script type="module" src="/app.js"></script></head><body><div id="app" data-title="${escaped}" data-kind="${kind}"></div><noscript>工作台需要启用 JavaScript。</noscript></body></html>`,
  });
  const styles = await Promise.all(
    ["tokens", "base", "sidebar", "transcript", "composer", "details", "dialogs", "features"].map((name) =>
      readFile(new URL(`../assets/workbench-${name}.css`, import.meta.url), "utf8"),
    ),
  );
  assets.set("/app.css", { type: "text/css; charset=utf-8", body: styles.join("") });
  assets.set("/app.js", {
    type: "text/javascript; charset=utf-8",
    body: `${options.extensionModule === undefined ? "const extensions = {};" : 'import { extensions } from "/product.js";'} import { UiClient } from "/ui/client.js"; import { mountWebUI } from "/webui/index.js"; ${options.browserLogin ? 'import { browserLogin } from "/webui/browser-login.js";' : ""} const root = document.getElementById("app"); mountWebUI(root, new UiClient(), { title: root.dataset.title, kind: root.dataset.kind, extensions${options.browserLogin ? ', initialToken: browserLogin(), connectionHint: "在终端重新打开 Web UI，即可连接当前会话。"' : ""} });`,
  });
  if (options.extensionModule !== undefined)
    assets.set("/product.js", { type: "text/javascript; charset=utf-8", body: options.extensionModule });
  for (const name of [
    "index",
    "dom",
    "components",
    "markdown",
    "markdown-heal",
    "syntax-highlight",
    "reading",
    "reading-block",
    "tool-group",
    "inspector",
    "resource-list",
    "connection-dialog",
    "choice-menu",
    "composer",
    "composer-images",
    "file-autocomplete",
    "browser-login",
    "commands",
    "navigation",
    "workspace",
    "tasks",
    "theme",
    "resize-handle",
    "context-ring",
    "tool-card",
    "diff-view",
    "diff-comments",
    "change-preview",
    "session-export-ui",
    "notifications-coordinator",
  ]) {
    let body = await readFile(new URL(`./${name}.js`, import.meta.url), "utf8");
    if (name === "diff-view" || name === "change-preview") {
      body = body
        .replaceAll('from "diff"', 'from "/webui/vendor-diff.js"')
        .replaceAll("from 'diff'", 'from "/webui/vendor-diff.js"');
    }
    assets.set(`/webui/${name}.js`, {
      type: "text/javascript; charset=utf-8",
      body,
    });
  }
  const diffBundle = await readFile(new URL("./dist/diff.js", import.meta.resolve("diff/package.json")), "utf8");
  assets.set("/webui/vendor-diff.js", {
    type: "text/javascript; charset=utf-8",
    body: `${diffBundle}\nexport const { parsePatch } = globalThis.Diff;\n`,
  });
  assets.set("/webui/icons.js", {
    type: "text/javascript; charset=utf-8",
    body: `export { default as createElement } from "/webui/lucide/createElement.mjs"; export const icons = ${JSON.stringify(icons)};`,
  });
  const lucide = new URL("../esm/", import.meta.resolve("lucide"));
  for (const name of ["createElement", "defaultAttributes"])
    assets.set(`/webui/lucide/${name}.mjs`, {
      type: "text/javascript; charset=utf-8",
      body: await readFile(new URL(`${name}.mjs`, lucide), "utf8"),
    });
  const client = new URL(import.meta.resolve("@sortedyuan/ui-client"));
  for (const name of ["client", "protocol"])
    assets.set(`/ui/${name}.js`, {
      type: "text/javascript; charset=utf-8",
      body: await readFile(new URL(`./${name}.js`, client), "utf8"),
    });
  return assets;
}

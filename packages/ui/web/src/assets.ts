import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, posix } from "node:path";
import type { UiAssets } from "@sortedyuan/ui-client/server";
import { createWebUiI18n } from "./i18n.js";
import type { WebUiAssetsOptions } from "./types.js";

const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (char) => HTML_ESCAPE_MAP[char] ?? char);
}

async function collectBundleAssets(
  rootDir: string,
  assets: Map<string, { type: string; body: string }>,
  prefix = "",
): Promise<void> {
  const entries = await readdir(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const absPath = join(rootDir, entry.name);
    const webPath = prefix ? posix.join(prefix, entry.name) : `/${entry.name}`;
    if (entry.isDirectory()) {
      await collectBundleAssets(absPath, assets, webPath);
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs")) {
      assets.set(webPath, {
        type: "text/javascript; charset=utf-8",
        body: await readFile(absPath, "utf8"),
      });
    } else if (entry.name.endsWith(".map")) {
      assets.set(webPath, {
        type: "application/json; charset=utf-8",
        body: await readFile(absPath, "utf8"),
      });
    }
  }
}

/**
 * Serves pre-built static ES module bundles (built via esbuild) and CSS assets.
 * No CDN, runtime transpilation, inline scripts, or bare specifier rewriting.
 * @experimental
 */
export async function webUiAssets(
  title: string,
  kind: "session" | "task",
  options: WebUiAssetsOptions = {},
): Promise<UiAssets> {
  const i18n = createWebUiI18n({
    ...(options.locale ? { locale: options.locale } : {}),
    ...(options.brand ? { brand: options.brand } : {}),
    title,
  });
  const escaped = escapeHtml(title);
  const brandName = escapeHtml(i18n.brandName);
  const workbenchLabel = escapeHtml(kind === "task" ? i18n.t("app.taskWorkbench") : i18n.t("app.sessionWorkbench"));
  const noscriptText = escapeHtml(i18n.t("app.noscript"));
  const pageTitle =
    brandName === escaped ? `${escaped} · ${workbenchLabel}` : `${escaped} · ${brandName} ${workbenchLabel}`;

  const assets = new Map<string, { type: string; body: string }>();
  assets.set("/", {
    type: "text/html; charset=utf-8",
    body: `<!doctype html><html lang="${i18n.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${pageTitle}</title><link rel="stylesheet" href="/app.css"><script type="module" src="/app.js"></script></head><body><div id="app" data-title="${escaped}" data-kind="${kind}" data-locale="${i18n.locale}" data-brand="${brandName}"></div><noscript>${noscriptText}</noscript></body></html>`,
  });

  const styles = await Promise.all(
    ["tokens", "base", "sidebar", "transcript", "composer", "details", "dialogs", "features"].map((name) =>
      readFile(new URL(`../assets/workbench-${name}.css`, import.meta.url), "utf8"),
    ),
  );
  assets.set("/app.css", { type: "text/css; charset=utf-8", body: styles.join("") });

  const connectionHintJson = JSON.stringify(i18n.t("connection.browserLoginHint"));
  const brandOption = options.brand ? `, brand: ${JSON.stringify(options.brand)}` : "";
  assets.set("/app.js", {
    type: "text/javascript; charset=utf-8",
    body: `${options.extensionModule === undefined ? "const extensions = {};" : 'import { extensions } from "/product.js";'} import { UiClient } from "/ui/client.js"; import { mountWebUI } from "/webui/index.js"; ${options.browserLogin ? 'import { browserLogin } from "/webui/browser-login.js";' : ""} const root = document.getElementById("app"); mountWebUI(root, new UiClient(), { title: root.dataset.title, kind: root.dataset.kind, locale: root.dataset.locale${brandOption}, extensions${options.browserLogin ? `, initialToken: browserLogin(), connectionHint: ${connectionHintJson}` : ""} });`,
  });
  if (options.extensionModule !== undefined) {
    assets.set("/product.js", { type: "text/javascript; charset=utf-8", body: options.extensionModule });
  }

  const browserBundleDir = fileURLToPath(new URL("./browser/", import.meta.url));
  await collectBundleAssets(browserBundleDir, assets);
  return assets;
}

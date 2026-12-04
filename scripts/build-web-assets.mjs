import { build } from "esbuild";
import { rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const repository = fileURLToPath(new URL("../", import.meta.url));

const BROWSER_IMPORT_MAP = new Map([
  ["@sortedyuan/web-ui", "/webui/index.js"],
  ["@sortedyuan/ui-client", "/ui/client.js"],
]);

function createBrowserImportMapPlugin() {
  return {
    name: "may-browser-import-map",
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^@sortedyuan\/(?:web-ui|ui-client)$/ }, (args) => {
        const mapped = BROWSER_IMPORT_MAP.get(args.path);
        if (!mapped) return null;
        return { path: mapped, external: true };
      });
    },
  };
}

async function cleanSubdir(parentDir, subdirName) {
  const target = resolve(parentDir, subdirName);
  if (dirname(target) !== parentDir) {
    throw new Error(`Browser bundle output directory is outside ${parentDir}`);
  }
  await rm(target, { recursive: true, force: true });
  return target;
}

async function buildWebUi() {
  const distDir = resolve(repository, "packages/ui/web/dist");
  const outdir = await cleanSubdir(distDir, "browser");
  await build({
    absWorkingDir: repository,
    entryPoints: {
      "webui/index": "packages/ui/web/src/index.ts",
      "webui/browser-login": "packages/ui/web/src/browser-login.ts",
      "webui/components": "packages/ui/web/src/components.ts",
      "webui/markdown": "packages/ui/web/src/markdown.ts",
      "webui/change-preview": "packages/ui/web/src/change-preview.ts",
      "ui/client": "packages/ui/client/src/client.ts",
      "ui/protocol": "packages/ui/client/src/protocol.ts",
    },
    outdir,
    chunkNames: "webui/chunks/[name]-[hash]",
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "browser",
    target: ["es2022"],
    sourcemap: true,
  });
}

async function buildDesktop() {
  const distDir = resolve(repository, "apps/maybecode-desktop/dist");
  const outdir = await cleanSubdir(distDir, "browser");
  await build({
    absWorkingDir: repository,
    entryPoints: {
      "desktop/index": "apps/maybecode-desktop/src/renderer/index.ts",
    },
    outdir,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2022"],
    sourcemap: true,
    plugins: [createBrowserImportMapPlugin()],
  });
}

async function buildMaybeClaw() {
  const distDir = resolve(repository, "apps/maybeclaw/dist");
  const outdir = await cleanSubdir(distDir, "browser");
  await build({
    absWorkingDir: repository,
    entryPoints: {
      "gateway-browser": "apps/maybeclaw/src/gateway-browser.ts",
    },
    outdir,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2022"],
    sourcemap: true,
    plugins: [createBrowserImportMapPlugin()],
  });
}

async function buildMaybeCode() {
  const distDir = resolve(repository, "apps/maybecode/dist");
  const outdir = await cleanSubdir(distDir, "browser");
  await build({
    absWorkingDir: repository,
    entryPoints: {
      "web-extension": "apps/maybecode/src/web-extension.ts",
    },
    outdir,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2022"],
    sourcemap: true,
    plugins: [createBrowserImportMapPlugin()],
  });
}

const TARGETS = {
  "web-ui": buildWebUi,
  desktop: buildDesktop,
  maybeclaw: buildMaybeClaw,
  maybecode: buildMaybeCode,
};

const { values } = parseArgs({
  options: {
    target: { type: "string", multiple: true },
  },
});

const requested = values.target?.length ? [...new Set(values.target)] : Object.keys(TARGETS);
for (const name of requested) {
  if (!(name in TARGETS)) {
    throw new Error(`Unknown web asset target: ${name}. Expected one of: ${Object.keys(TARGETS).join(", ")}`);
  }
}

await Promise.all(requested.map((name) => TARGETS[name]()));

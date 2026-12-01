import { omitUndefined } from "@sortedyuan/may/core";
import type { ApplicationUiHost } from "@sortedyuan/ui-client/application";
import { startUiServer } from "@sortedyuan/ui-client/server";
import { webUiAssets } from "@sortedyuan/web-ui/assets";
import { readFile } from "node:fs/promises";

export async function startMaybeCodeWebServer(
  host: ApplicationUiHost,
  options: { token: string; port?: number; browserLogin?: boolean; exit?: () => void },
) {
  const rawExtension = await readFile(
    new URL("./web-extension.js", import.meta.resolve("@sortedyuan/maybecode")),
    "utf8",
  );
  const extensionModule = rawExtension
    .replaceAll('from "@sortedyuan/web-ui"', 'from "/webui/index.js"')
    .replaceAll("from '@sortedyuan/web-ui'", 'from "/webui/index.js"');
  const assets = new Map(
    await webUiAssets("MaybeCode", "session", omitUndefined({ extensionModule, browserLogin: options.browserLogin })),
  );
  return startUiServer({ host, assets, ...options, close: () => host.close() });
}

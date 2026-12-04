import { omitUndefined } from "@sortedyuan/may/core";
import type { ApplicationUiHost } from "@sortedyuan/ui-client/application";
import { startUiServer } from "@sortedyuan/ui-client/server";
import { webUiAssets } from "@sortedyuan/web-ui/assets";
import { readFile } from "node:fs/promises";

export async function startMaybeCodeWebServer(
  host: ApplicationUiHost,
  options: { token: string; port?: number; browserLogin?: boolean; exit?: () => void },
) {
  const extensionModule = await readFile(
    new URL("./browser/web-extension.js", import.meta.resolve("@sortedyuan/maybecode")),
    "utf8",
  );
  const assets = new Map(
    await webUiAssets(
      "MaybeCode",
      "session",
      omitUndefined({
        extensionModule,
        browserLogin: options.browserLogin,
        brand: { name: "MaybeCode" },
      }),
    ),
  );
  return startUiServer({ host, assets, ...options, close: () => host.close() });
}

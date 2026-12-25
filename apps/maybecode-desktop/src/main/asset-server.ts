import { randomBytes, timingSafeEqual } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { webUiAssets } from "@sortedyuan/web-ui/assets";
import type { ManagedHostTarget } from "./host-supervisor.js";

export interface DesktopAssetServerOptions {
  readonly resolveTarget: (workspaceId: string) => ManagedHostTarget | undefined;
}

export interface DesktopAssetServer {
  readonly url: string;
  readonly sessionToken: string;
  close(): Promise<void>;
}

async function collectStaticBundles(
  rootDir: string,
  assets: Map<string, { type: string; body: string }>,
  prefix = "",
): Promise<void> {
  const entries = await readdir(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const absPath = join(rootDir, entry.name);
    const webPath = prefix ? posix.join(prefix, entry.name) : `/${entry.name}`;
    if (entry.isDirectory()) {
      await collectStaticBundles(absPath, assets, webPath);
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

function authorizedSession(req: IncomingMessage, expectedToken: string): boolean {
  const supplied = req.headers.authorization ?? "";
  const expected = `Bearer ${expectedToken}`;
  return (
    Buffer.byteLength(supplied) === Buffer.byteLength(expected) &&
    timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
  );
}

function isTrustedOrigin(req: IncomingMessage, origin: string): boolean {
  return (
    Boolean(origin) &&
    req.headers.host === new URL(origin).host &&
    (req.headers.origin === undefined || req.headers.origin === origin)
  );
}

function setDesktopSecurityHeaders(res: ServerResponse): void {
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader(
    "content-security-policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob: https: http:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
}

/**
 * Local loopback asset server + authenticated same-origin reverse proxy for managed/attached hosts.
 * All browser extensions and diff parsers come directly from `@sortedyuan/web-ui` (no cross-app path reads).
 * Keeps host CSRF/origin checks intact and prevents leaking host control tokens into the renderer.
 */
export async function startDesktopAssetServer(options: DesktopAssetServerOptions): Promise<DesktopAssetServer> {
  const sessionToken = randomBytes(32).toString("base64url");
  const here = dirname(fileURLToPath(import.meta.url));
  const rendererBrowserDist = resolve(here, "../browser");
  const rendererAssets = resolve(here, "../../assets");

  const baseAssets = new Map(await webUiAssets("MaybeCode", "session", { brand: { name: "MaybeCode" } }));

  const desktopCss = await readFile(resolve(rendererAssets, "desktop.css"), "utf8");
  const surfacesCss = await readFile(resolve(rendererAssets, "desktop-surfaces.css"), "utf8");
  const titlebarCss = await readFile(resolve(rendererAssets, "desktop-titlebar.css"), "utf8");
  baseAssets.set("/desktop.css", { type: "text/css; charset=utf-8", body: desktopCss });
  baseAssets.set("/desktop-surfaces.css", { type: "text/css; charset=utf-8", body: surfacesCss });
  baseAssets.set("/desktop-titlebar.css", { type: "text/css; charset=utf-8", body: titlebarCss });

  await collectStaticBundles(rendererBrowserDist, baseAssets);

  baseAssets.set("/", {
    type: "text/html; charset=utf-8",
    body: [
      "<!doctype html>",
      '<html lang="zh-CN">',
      "<head>",
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width,initial-scale=1">',
      '<meta name="color-scheme" content="light dark">',
      "<title>MaybeCode</title>",
      '<link rel="stylesheet" href="/app.css">',
      '<link rel="stylesheet" href="/desktop.css">',
      '<link rel="stylesheet" href="/desktop-surfaces.css">',
      '<link rel="stylesheet" href="/desktop-titlebar.css">',
      '<script type="module" src="/desktop/index.js"></script>',
      "</head>",
      '<body><div id="desktop-root"></div><noscript>MaybeCode 桌面客户端需要启用 JavaScript。</noscript></body>',
      "</html>",
    ].join(""),
  });

  let origin = "";
  const activeProxies = new Set<() => void>();

  const server = createServer((req, res) => {
    setDesktopSecurityHeaders(res);
    if (!isTrustedOrigin(req, origin)) {
      res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Untrusted origin or host" }));
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Invalid request URL" }));
      return;
    }

    const proxyMatch = /^\/hosts\/([^/]+)(\/api\/ui\/.*)$/u.exec(parsed.pathname);
    if (proxyMatch) {
      if (!authorizedSession(req, sessionToken)) {
        res.writeHead(401, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Desktop session unauthorized" }));
        return;
      }
      let workspaceId: string;
      try {
        workspaceId = decodeURIComponent(proxyMatch[1] ?? "");
      } catch {
        res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Invalid workspace identifier" }));
        return;
      }
      const upstreamPath = `${proxyMatch[2] ?? ""}${parsed.search}`;
      const target = options.resolveTarget(workspaceId);
      if (!target) {
        res.writeHead(503, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "工作区宿主尚未启动或已断开连接。" }));
        return;
      }
      proxyToHost(req, res, target, upstreamPath, activeProxies);
      return;
    }

    if (req.method === "GET") {
      const asset = baseAssets.get(parsed.pathname);
      if (asset) {
        res.writeHead(200, { "content-type": asset.type });
        res.end(asset.body);
        return;
      }
    }

    res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", rejectListen);
      resolveListen();
    });
  });

  const address = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${address.port}`;

  let closing: Promise<void> | undefined;
  return {
    url: origin,
    sessionToken,
    close: () =>
      (closing ??= new Promise<void>((resolveClose, rejectClose) => {
        for (const abort of activeProxies) abort();
        activeProxies.clear();
        server.close((error) => (error ? rejectClose(error) : resolveClose()));
        server.closeAllConnections();
      })),
  };
}

const PROXY_ALLOWED_RESPONSE_HEADERS = new Set<string>([
  "content-type",
  "content-length",
  "content-disposition",
  "x-accel-buffering",
  "x-may-ui-status",
]);

function proxyToHost(
  req: IncomingMessage,
  res: ServerResponse,
  target: ManagedHostTarget,
  upstreamPath: string,
  activeProxies: Set<() => void>,
): void {
  const upstreamUrl = new URL(upstreamPath, target.url);
  const headers: Record<string, string> = {
    host: upstreamUrl.host,
    authorization: `Bearer ${target.token}`,
  };
  if (typeof req.headers["content-type"] === "string") headers["content-type"] = req.headers["content-type"];
  if (typeof req.headers.accept === "string") headers.accept = req.headers.accept;

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    activeProxies.delete(abort);
  };
  const abort = () => {
    cleanup();
    if (!upstream.destroyed) upstream.destroy();
    if (!res.destroyed) res.destroy();
  };

  const upstream = httpRequest(
    {
      protocol: upstreamUrl.protocol,
      hostname: upstreamUrl.hostname,
      port: upstreamUrl.port,
      method: req.method ?? "GET",
      path: `${upstreamUrl.pathname}${upstreamUrl.search}`,
      headers,
    },
    (upstreamRes) => {
      const responseHeaders: Record<string, string | string[]> = {};
      for (const [key, value] of Object.entries(upstreamRes.headers)) {
        if (value === undefined) continue;
        const lower = key.toLowerCase();
        if (!PROXY_ALLOWED_RESPONSE_HEADERS.has(lower)) continue;
        responseHeaders[lower] = value;
      }
      responseHeaders["cache-control"] = "no-store";
      responseHeaders["x-content-type-options"] = "nosniff";
      responseHeaders["referrer-policy"] = "no-referrer";

      let upstreamEnded = false;
      const handleUpstreamAbort = () => {
        cleanup();
        if (!upstreamRes.destroyed) upstreamRes.destroy();
        if (!res.writableEnded && !res.destroyed) res.destroy();
      };
      upstreamRes.once("end", () => {
        upstreamEnded = true;
        cleanup();
      });
      upstreamRes.once("aborted", handleUpstreamAbort);
      upstreamRes.once("error", handleUpstreamAbort);
      upstreamRes.once("close", () => {
        if (!upstreamEnded && !upstreamRes.complete) {
          handleUpstreamAbort();
        } else {
          cleanup();
        }
      });

      res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders);
      const contentType = upstreamRes.headers["content-type"] ?? "";
      if (contentType.includes("text/event-stream")) res.flushHeaders();
      upstreamRes.pipe(res);
    },
  );

  activeProxies.add(abort);

  upstream.once("error", () => {
    cleanup();
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "无法连接到本地工作区宿主。" }));
    } else if (!res.destroyed) {
      res.destroy();
    }
  });
  req.once("aborted", () => {
    cleanup();
    if (!upstream.destroyed) upstream.destroy();
  });
  req.once("error", () => {
    cleanup();
    if (!upstream.destroyed) upstream.destroy();
  });
  res.once("error", () => {
    cleanup();
    if (!upstream.destroyed) upstream.destroy();
  });
  res.once("close", () => {
    cleanup();
    if (!upstream.destroyed) upstream.destroy();
  });
  req.pipe(upstream);
}

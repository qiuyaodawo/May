import { timingSafeEqual } from "node:crypto";
import { BrowserLogin } from "./browser-login.js";
export { BrowserLogin } from "./browser-login.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  UiError,
  type UiCommand,
  type UiHost,
  type UiImageAttachmentInput,
  type UiReceipt,
  type UiField,
} from "./protocol.js";
import {
  SseEventFeed,
  type SseEventFeedOptions,
  type SseFeedSubscriberOptions,
  type SseWritableSink,
} from "./sse-feed.js";
export { SseEventFeed, type SseEventFeedOptions, type SseFeedSubscriberOptions, type SseWritableSink };
import { readHostStatus } from "./status.js";

/** @experimental */
export type UiAssets = ReadonlyMap<string, { readonly type: string; readonly body: string }>;

/**
 * Mount behind the host's authentication/origin checks. GET assets contain no secrets.
 * @experimental
 */
export function createUiRouter(host: UiHost, exit?: () => void) {
  const receipts = new Map<string, { key: string; result: Promise<UiReceipt> }>();
  let hostUnsubscribe: (() => void) | undefined;
  const feed = new SseEventFeed({
    maxSubscribers: 16,
    maxQueueFrames: 256,
    coalesceMs: 120,
    encodeInvalidation: () => {
      const status = readHostStatus(host);
      return status ? JSON.stringify({ revision: status.revision }) : "{}";
    },
  });
  const detachHostIfIdle = () => {
    if (feed.size === 0 && hostUnsubscribe) {
      hostUnsubscribe();
      hostUnsubscribe = undefined;
    }
  };
  let closed = false;
  return {
    async route(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (!url.pathname.startsWith("/api/ui/")) return false;
      try {
        if (closed) throw new UiError(503, "宿主正在关闭。");
        if (req.method === "GET" && url.pathname === "/api/ui/media" && host.media) {
          const selected = url.searchParams.get("selected") ?? "",
            id = url.searchParams.get("id") ?? "";
          if (url.searchParams.get("hostId") !== host.hostId) throw new UiError(409, "宿主已改变。");
          if (!selected || selected.length > 256 || !/^[a-f0-9]{64}$/.test(id))
            throw new UiError(400, "图片参数无效。");
          const media = await host.media(selected, id);
          res.writeHead(200, {
            "content-type": media.mediaType,
            "content-length": media.data.byteLength,
            "content-disposition": `inline; filename="${id}.${media.mediaType.slice(6)}"`,
          });
          res.end(media.data);
        } else if (req.method === "GET" && url.pathname === "/api/ui/status") {
          const status = readHostStatus(host);
          if (!status) throw new UiError(404, "接口不存在。");
          sendJson(res, 200, status);
        } else if (req.method === "GET" && url.pathname === "/api/ui/snapshot") {
          const selected = url.searchParams.get("selected") ?? undefined;
          if (selected && selected.length > 256) throw new UiError(400, "无效的资源 ID。");
          sendJson(res, 200, await host.snapshot(selected));
        } else if (req.method === "GET" && url.pathname === "/api/ui/complete" && host.complete) {
          const selected = url.searchParams.get("selected") ?? "",
            text = url.searchParams.get("text") ?? "";
          if (
            url.searchParams.get("hostId") !== host.hostId ||
            !selected ||
            selected.length > 256 ||
            text.length > 16_384
          )
            throw new UiError(400, "命令补全参数无效。");
          sendJson(res, 200, await host.complete(selected, text));
        } else if (
          req.method === "GET" &&
          ["/api/ui/resources", "/api/ui/history", "/api/ui/field"].includes(url.pathname)
        ) {
          if (url.searchParams.get("hostId") !== host.hostId) throw new UiError(409, "宿主已改变，请刷新后重读。");
          const selected = url.searchParams.get("selected"),
            query = url.searchParams.get("query") ?? "",
            cursor = url.searchParams.get("cursor");
          if (query.length > 256 || (cursor?.length ?? 0) > 4096 || (selected?.length ?? 0) > 256)
            throw new UiError(400, "读取参数过长。");
          const request = { query, ...(cursor ? { cursor } : {}) };
          if (url.pathname.endsWith("/resources") && host.resources) sendJson(res, 200, await host.resources(request));
          else if (url.pathname.endsWith("/history") && selected && host.history)
            sendJson(res, 200, await host.history(selected, request));
          else if (url.pathname.endsWith("/field") && selected && host.field) {
            const blockId = url.searchParams.get("block") ?? "",
              field = url.searchParams.get("field") as UiField;
            const offset = Number(url.searchParams.get("offset") ?? 0),
              version = url.searchParams.get("version");
            if (
              !blockId ||
              blockId.length > 512 ||
              !["input", "text", "reasoning", "diagnostic", "presentation", "request"].includes(field) ||
              !Number.isSafeInteger(offset) ||
              offset < 0 ||
              (version?.length ?? 0) > 128
            )
              throw new UiError(400, "详情参数不正确。");
            sendJson(res, 200, await host.field(selected, { blockId, field, offset, ...(version ? { version } : {}) }));
          } else throw new UiError(400, "宿主不支持此读取或未指定资源。");
        } else if (req.method === "GET" && url.pathname === "/api/ui/events") {
          if (!feed.canAccept()) throw new UiError(429, "连接窗口过多。");
          const hasStatus = readHostStatus(host) !== undefined;
          const statusMode = req.headers["x-may-ui-mode"] === "status";
          if (!hostUnsubscribe) {
            hostUnsubscribe = host.subscribe(() => feed.notify());
          }
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-store",
            "x-accel-buffering": "no",
            "x-may-ui-status": hasStatus ? "1" : "0",
          });
          const accepted = feed.subscribe(res, {
            mode: statusMode ? "status" : "interactive",
            onDisconnect: detachHostIfIdle,
          });
          if (!accepted) {
            detachHostIfIdle();
            res.destroy();
          }
        } else if (req.method === "POST" && url.pathname === "/api/ui/commands") {
          const command = validateCommand(await readJson(req, MAX_COMMAND_BODY_BYTES));
          if (command.hostId !== host.hostId) throw new UiError(409, "宿主已重启。请检查最新状态后重新操作。");
          const key = JSON.stringify({
            ...command,
            args: Object.fromEntries(Object.entries(command.args).sort(([a], [b]) => a.localeCompare(b))),
          });
          let receipt = receipts.get(command.requestId);
          if (receipt && receipt.key !== key) throw new UiError(409, "请求 ID 已被其它命令使用。");
          if (!receipt) {
            // Do not silently evict a receipt and later repeat a side effect.
            if (receipts.size >= 4096) throw new UiError(429, "本次宿主的命令凭据已满，请在空闲时重启服务。");
            receipt = { key, result: Promise.resolve().then(() => host.execute(command)) };
            receipts.set(command.requestId, receipt);
          }
          const result = await receipt.result;
          if (result.disconnect && exit) res.once("finish", exit);
          sendJson(res, 200, result);
        } else throw new UiError(404, "接口不存在。");
      } catch (error) {
        if (!res.headersSent)
          sendJson(res, error instanceof UiError ? error.status : 400, {
            error: error instanceof UiError ? error.message : "操作失败。请检查宿主日志、配置或当前状态。",
          });
        else res.destroy();
      }
      return true;
    },
    close() {
      closed = true;
      feed.close();
      detachHostIfIdle();
    },
  };
}

/** @experimental */
export async function startUiServer(options: {
  host: UiHost;
  assets: UiAssets;
  token: string;
  port?: number;
  browserLogin?: boolean;
  close?: () => Promise<void>;
  exit?: () => void;
}) {
  validateToken(options.token);
  const port = options.port ?? 3940;
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
  const router = createUiRouter(options.host, () => {
    if (options.exit) options.exit();
    else close().catch(rejectClosed);
  });
  const login = options.browserLogin ? new BrowserLogin(options.token) : undefined;
  let origin = "";
  const requests = new Set<Promise<void>>();
  const server = createServer((req, res) => {
    const work = (async () => {
      secureHeaders(res);
      if (!trustedRequest(req, origin)) {
        sendJson(res, 403, { error: "Untrusted origin or host" });
        return;
      }
      if (login && req.method === "POST" && req.url === "/api/ui/connect") {
        try {
          const body = await readJson(req);
          if (
            !body ||
            typeof body !== "object" ||
            Array.isArray(body) ||
            Object.keys(body).length !== 1 ||
            !("ticket" in body)
          )
            throw new UiError(400, "连接请求无效。");
          sendJson(res, 200, { token: login.redeem(body.ticket) });
        } catch (error) {
          if (!(error instanceof UiError)) throw error;
          sendJson(res, error.status, { error: error.message });
        }
        return;
      }
      const asset = options.assets.get(req.url ?? "/");
      if (req.method === "GET" && asset) {
        res.writeHead(200, { "content-type": asset.type });
        res.end(asset.body);
        return;
      }
      if (!authorized(req, options.token)) {
        sendJson(res, 401, { error: "请输入控制令牌。" });
        return;
      }
      if (!(await router.route(req, res))) sendJson(res, 404, { error: "Not found" });
    })()
      .catch(() => {
        if (!res.headersSent) sendJson(res, 500, { error: "Host unavailable" });
        else res.destroy();
      })
      .finally(() => requests.delete(work));
    requests.add(work);
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 3000;
  server.maxConnections = 64;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let closing: Promise<void> | undefined;
  let rejectClosed: (error: unknown) => void;
  const closed = new Promise<void>((resolve, reject) => {
    rejectClosed = reject;
    server.once("close", () => {
      if (closing) closing.then(resolve, reject);
      else resolve();
    });
  });
  const close = () =>
    (closing ??= (async () => {
      login?.clear();
      router.close();
      const stopped = new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      server.closeAllConnections();
      const results = await Promise.allSettled([Promise.resolve().then(() => options.close?.()), ...requests, stopped]);
      const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason as unknown);
      if (errors.length) throw new AggregateError(errors, "UI server shutdown failed");
    })());
  return {
    url: origin,
    closed,
    createLoginUrl: () => {
      if (!login || closing) throw new Error("当前服务不接受浏览器连接凭据。");
      return `${origin}/#may-connect=${login.issue()}`;
    },
    close,
  };
}

/** @experimental */
export function secureHeaders(res: ServerResponse): void {
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader(
    "content-security-policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob: https: http:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
}
/** @experimental */
export function validateToken(token: string): void {
  if (!/^[\x21-\x7e]{32,256}$/.test(token))
    throw new Error("Control token must be 32..256 printable non-space ASCII characters");
}
/** @experimental */
export function trustedRequest(req: IncomingMessage, origin: string): boolean {
  return (
    Boolean(origin) &&
    req.headers.host === new URL(origin).host &&
    (req.headers.origin === undefined || req.headers.origin === origin)
  );
}
/** @experimental */
export function authorized(req: IncomingMessage, token: string): boolean {
  const supplied = req.headers.authorization ?? "",
    expected = `Bearer ${token}`;
  return (
    Buffer.byteLength(supplied) === Buffer.byteLength(expected) &&
    timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
  );
}
/** @experimental */
export function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}
const DEFAULT_JSON_BODY_BYTES = 256 * 1024;
const MAX_COMMAND_BODY_BYTES = 18 * 1024 * 1024;
const MAX_IMAGE_ATTACHMENTS = 8;
const MAX_IMAGE_BASE64_LENGTH = 4 * 1024 * 1024;
const ALLOWED_IMAGE_MIME = /^image\/(png|jpeg|jpg|webp|gif)$/i;

async function readJson(req: IncomingMessage, maxBytes = DEFAULT_JSON_BODY_BYTES): Promise<unknown> {
  if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") throw new UiError(400, "需要 JSON。");
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk as Uint8Array);
    size += bytes.length;
    if (size > maxBytes) throw new UiError(413, "请求过大。");
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function isValidAttachment(value: unknown): value is UiImageAttachmentInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  if (Object.keys(item).some((key) => key !== "data" && key !== "mimeType" && key !== "filename")) return false;
  if (typeof item.mimeType !== "string" || !ALLOWED_IMAGE_MIME.test(item.mimeType)) return false;
  if (
    typeof item.data !== "string" ||
    item.data.length === 0 ||
    item.data.length > MAX_IMAGE_BASE64_LENGTH ||
    !/^[A-Za-z0-9+/=\s]+$/.test(item.data)
  )
    return false;
  if (item.filename !== undefined && (typeof item.filename !== "string" || item.filename.length > 256)) return false;
  return true;
}
function validateCommand(value: unknown): UiCommand {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new UiError(400, "无效的命令。");
  const c = value as UiCommand;
  if (
    Object.keys(c).some(
      (key) =>
        ![
          "version",
          "hostId",
          "requestId",
          "name",
          "targetId",
          "expectedActiveId",
          "args",
          "attachments",
          "feedback",
        ].includes(key),
    ) ||
    c.version !== 1 ||
    typeof c.hostId !== "string" ||
    c.hostId.length > 128 ||
    typeof c.requestId !== "string" ||
    !/^[a-zA-Z0-9._:-]{1,100}$/.test(c.requestId) ||
    (c.expectedActiveId !== undefined &&
      (typeof c.expectedActiveId !== "string" || !c.expectedActiveId || c.expectedActiveId.length > 256)) ||
    typeof c.name !== "string" ||
    !/^[a-z][a-z0-9.-]{1,80}$/.test(c.name) ||
    !(c.targetId === null || (typeof c.targetId === "string" && c.targetId.length <= 256)) ||
    !c.args ||
    typeof c.args !== "object" ||
    Array.isArray(c.args) ||
    Object.keys(c.args).length > 12 ||
    Object.values(c.args).some((v) => typeof v !== "string" || v.length > 64 * 1024) ||
    (c.args.feedback !== undefined && c.args.feedback.length > 4096) ||
    (c.feedback !== undefined && (typeof c.feedback !== "string" || c.feedback.length > 4096)) ||
    (c.attachments !== undefined &&
      (!Array.isArray(c.attachments) ||
        c.attachments.length > MAX_IMAGE_ATTACHMENTS ||
        !c.attachments.every(isValidAttachment)))
  )
    throw new UiError(400, "无效的命令。");
  return c;
}

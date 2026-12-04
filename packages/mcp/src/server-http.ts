import { createMcpHandler, type Server } from "@modelcontextprotocol/server";
import { bounded, denied, label, validatePrincipal } from "./server-auth.js";
import type { MayMcpPrincipal, MayMcpServerOptions } from "./server-types.js";
import { object } from "./tasks.js";
import { freezeTree } from "./value-support.js";

type ServerFactory = (principal: MayMcpPrincipal, reauthenticate?: (signal: AbortSignal) => Promise<void>) => Server;

export function resolveServerOptions(options: MayMcpServerOptions): {
  endpoint: URL;
  timeout: number;
  origins: ReadonlySet<string>;
} {
  const endpoint = new URL(options.endpoint);
  if (
    endpoint.href !== options.endpoint ||
    endpoint.username ||
    endpoint.password ||
    endpoint.hash ||
    endpoint.search ||
    !(
      endpoint.protocol === "https:" ||
      (endpoint.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(endpoint.hostname))
    ) ||
    !label(options.workspaceId) ||
    typeof options.authenticate !== "function" ||
    typeof options.authorize !== "function" ||
    typeof options.executor?.execute !== "function"
  )
    throw new Error("Invalid May MCP server configuration");
  const timeout = options.requestTimeoutMs ?? 60_000;
  if (
    !Number.isSafeInteger(timeout) ||
    timeout < 1 ||
    timeout > 300_000 ||
    (options.legacy !== undefined && !["reject", "stateless"].includes(options.legacy))
  )
    throw new Error("Invalid May MCP server limits");
  const origins = new Set(options.allowedOrigins ?? []);
  if (
    origins.size > 32 ||
    [...origins].some((origin) => new URL(origin).origin !== origin || !/^https?:/u.test(origin))
  )
    throw new Error("Invalid allowed Origin");
  return { endpoint, timeout, origins };
}

export function createServerHttp(
  options: MayMcpServerOptions,
  configuration: ReturnType<typeof resolveServerOptions>,
  lifetime: AbortSignal,
  factory: ServerFactory,
) {
  const { endpoint, timeout, origins } = configuration;
  const http = new Set<ReturnType<typeof createMcpHandler>>();
  let active = 0;
  const { workspaceId } = options;
  const valid = (principal: MayMcpPrincipal) => validatePrincipal(principal, workspaceId);
  return {
    async fetch(request: Request): Promise<Response> {
      if (lifetime.aborted) return failure(503);
      const host = request.headers.get("host");
      const origin = request.headers.get("origin");
      if (
        request.url !== endpoint.href ||
        (host !== null && host !== endpoint.host) ||
        (origin !== null && !origins.has(origin))
      )
        return failure(403);
      if (request.method !== "POST") return failure(405);
      if (active >= 64) return failure(429);
      active++;
      const signal = AbortSignal.any([lifetime, request.signal, AbortSignal.timeout(timeout)]);
      let handler: ReturnType<typeof createMcpHandler> | undefined;
      try {
        const principal = await bounded(signal, () => options.authenticate(request, signal));
        if (principal === undefined) return failure(401);
        try {
          valid(principal);
        } catch {
          return failure(403);
        }
        const captured = freezeTree(structuredClone(principal));
        if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return failure(415);
        const body = await readBody(request, signal);
        const reauthenticate = async (currentSignal: AbortSignal) => {
          const current = await options.authenticate(request, currentSignal);
          if (current === undefined || JSON.stringify(current) !== JSON.stringify(captured)) throw denied();
          valid(current);
        };
        const current = createMcpHandler(() => factory(captured, reauthenticate), {
          legacy: options.legacy ?? "reject",
          onerror() {},
        });
        handler = current;
        http.add(current);
        const response = await bounded(signal, () => current.fetch(request, { parsedBody: body }));
        const text = await bounded(signal, () => response.text());
        if (Buffer.byteLength(text) > 8 * 1024 * 1024) return failure(500);
        const headers = new Headers(response.headers);
        headers.set("cache-control", "no-store");
        headers.set("x-content-type-options", "nosniff");
        return new Response(text || null, { status: response.status, headers });
      } catch {
        return failure(signal.aborted ? 408 : 400);
      } finally {
        active--;
        if (handler !== undefined) {
          http.delete(handler);
          await handler.close();
        }
      }
    },
    async close(): Promise<void> {
      await Promise.allSettled([...http].map((handler) => handler.close()));
    },
  };
}

function failure(status: number): Response {
  return new Response("MCP request rejected", {
    status,
    headers: {
      "cache-control": "no-store",
      ...(status === 401 ? { "www-authenticate": 'Bearer realm="May MCP"' } : {}),
    },
  });
}
async function readBody(request: Request, signal: AbortSignal): Promise<unknown> {
  const reader = request.body?.getReader();
  if (reader === undefined) throw denied();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await bounded(signal, () => reader.read());
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > 1024 * 1024) throw denied();
      chunks.push(next.value);
    }
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!object(body) || typeof body.method !== "string" || body.method === "subscriptions/listen") throw denied();
    return body;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

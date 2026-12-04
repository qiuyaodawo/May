import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ApprovalDecision } from "@sortedyuan/may/permissions";
import { body, type Dispatch } from "./remote-protocol.js";

type DispatchRoute = "/v1/jobs" | "/v1/recover" | "/v1/cancel";

interface WorkerRoutes {
  available(): boolean;
  hasJob(id: string): boolean;
  view(id: string, after: number): unknown;
  dispatch(
    route: DispatchRoute,
    dispatch: Dispatch,
  ): Promise<{ permitted: true; value: unknown } | { permitted: false }>;
  cancel(id: string): Promise<void>;
  resolveApproval(id: string, requestId: string, decision: ApprovalDecision): Promise<boolean>;
}

export function createWorkerHttpHandler(
  secret: Buffer,
  maxRequestBytes: number,
  routes: WorkerRoutes,
): (request: IncomingMessage, response: ServerResponse) => void {
  return (request, response) => {
    void route(secret, maxRequestBytes, routes, request, response).catch(() =>
      reply(response, 400, { error: "Worker request rejected" }),
    );
  };
}

function isAuthorized(request: IncomingMessage, secret: Buffer): boolean {
  const encrypted = "encrypted" in request.socket && request.socket.encrypted === true;
  const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress ?? "");
  const supplied = Buffer.from((request.headers.authorization ?? "").replace(/^Bearer /u, ""));
  return (
    (encrypted || local) &&
    supplied.length === secret.length &&
    timingSafeEqual(supplied, secret) &&
    !request.headers.origin
  );
}

async function route(
  secret: Buffer,
  maxRequestBytes: number,
  routes: WorkerRoutes,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (!isAuthorized(request, secret)) {
    reply(response, 401, { error: "Unauthorized worker request" });
    return;
  }
  if (!routes.available()) {
    reply(response, 503, { error: "Worker unavailable; inspect durable recovery" });
    return;
  }
  const url = new URL(request.url ?? "/", "http://worker.invalid");
  const { pathname } = url;
  if (
    request.method === "POST" &&
    (pathname === "/v1/jobs" || pathname === "/v1/recover" || pathname === "/v1/cancel")
  ) {
    const result = await routes.dispatch(pathname, (await body(request, maxRequestBytes)) as Dispatch);
    if (result.permitted) reply(response, 200, result.value);
    else reply(response, 403, { error: "Worker execution denied" });
    return;
  }
  const match = /^\/v1\/jobs\/([a-f0-9]{64})(?:\/(cancel|approval))?$/u.exec(pathname);
  const id = match?.[1];
  if (id === undefined) {
    reply(response, 404, { error: "Unknown endpoint" });
    return;
  }
  if (!routes.hasJob(id)) {
    reply(response, 404, { error: "Unknown dispatch" });
    return;
  }
  const action = match?.[2];
  if (request.method === "GET" && action === undefined) {
    const after = Number(url.searchParams.get("after") ?? "0");
    if (!Number.isSafeInteger(after) || after < 0) throw new Error("Invalid event cursor");
    reply(response, 200, routes.view(id, after));
    return;
  }
  if (request.method === "POST" && action === "cancel") {
    await routes.cancel(id);
    reply(response, 200, { accepted: true });
    return;
  }
  if (request.method === "POST" && action === "approval") {
    const input = (await body(request, 4096)) as { requestId: string; decision: ApprovalDecision };
    if (typeof input.requestId !== "string" || !["allow", "allow-session", "deny"].includes(input.decision))
      throw new Error("Invalid approval");
    const accepted = await routes.resolveApproval(id, input.requestId, input.decision);
    reply(response, 200, { accepted });
    return;
  }
  reply(response, 405, { error: "Unsupported method" });
}

function reply(response: ServerResponse, status: number, value: unknown): void {
  if (response.writableEnded || response.destroyed) return;
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

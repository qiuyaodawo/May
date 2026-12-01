import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { UiSnapshot } from "@sortedyuan/ui-client";
import type { DesktopWorkspaceEntry, WorkspaceRuntimeSummary } from "../shared/types.js";
import type { ManagedHostTarget } from "./host-supervisor.js";

interface AttachedRecord {
  readonly entry: DesktopWorkspaceEntry;
  readonly target: ManagedHostTarget;
}

function parseLoopbackOrigin(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("请输入有效的本地回环地址（例如 http://127.0.0.1:3940）。");
  }
  if (parsed.protocol !== "http:" || (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost")) {
    throw new Error("出于安全限制，仅允许附着本机回环地址（127.0.0.1 / localhost）。");
  }
  if (parsed.hostname === "localhost") parsed.hostname = "127.0.0.1";
  return parsed;
}

/**
 * Manages memory-only connections attached to external MaybeCode hosts (e.g. CLI `/web` or `--ui web`).
 * Uses `redirect: "error"` so tickets and tokens can never be forwarded off loopback.
 * Detaching never terminates the external host.
 */
export class AttachManager {
  private readonly attached = new Map<string, AttachedRecord>();

  constructor(private readonly fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis)) {}

  listEntries(): readonly DesktopWorkspaceEntry[] {
    return [...this.attached.values()].map((item) => item.entry);
  }

  listSummaries(): readonly WorkspaceRuntimeSummary[] {
    return [...this.attached.values()].map((item) => ({
      workspaceId: item.entry.id,
      status: "running",
      hostId: item.target.hostId,
      proxyPath: `/hosts/${encodeURIComponent(item.entry.id)}`,
    }));
  }

  getTarget(workspaceId: string): ManagedHostTarget | undefined {
    return this.attached.get(workspaceId)?.target;
  }

  private async safeLoopbackFetch(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, redirect: "error" });
    } catch (error) {
      throw new Error("附着失败：目标地址不可达或尝试发生重定向（出于安全限制禁止跟随重定向）。", { cause: error });
    }
  }

  async attachLoginUrl(
    loginUrl: string,
  ): Promise<{ workspace: DesktopWorkspaceEntry; runtime: WorkspaceRuntimeSummary }> {
    const parsed = parseLoopbackOrigin(loginUrl);
    const hash = parsed.hash.startsWith("#") ? parsed.hash.slice(1) : parsed.hash;
    const params = new URLSearchParams(hash);
    const ticket = params.get("may-connect")?.trim();
    if (!ticket) {
      throw new Error("未在链接中找到一次性连接凭据（#may-connect=...）。请重新在终端执行 /web。");
    }
    const connectResponse = await this.safeLoopbackFetch(`${parsed.origin}/api/ui/connect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket }),
    });
    const connectBody = (await connectResponse.json().catch(() => ({}))) as { token?: string; error?: string };
    if (!connectResponse.ok || typeof connectBody.token !== "string" || !connectBody.token) {
      throw new Error(connectBody.error ?? "兑换一次性连接凭据失败，可能已过期或被使用。");
    }
    return this.attachWithToken(parsed.origin, connectBody.token);
  }

  async attachWithToken(
    baseUrl: string,
    token: string,
  ): Promise<{ workspace: DesktopWorkspaceEntry; runtime: WorkspaceRuntimeSummary }> {
    const parsed = parseLoopbackOrigin(baseUrl);
    const cleanToken = token.trim();
    if (cleanToken.length < 32 || cleanToken.length > 256) {
      throw new Error("控制令牌长度必须为 32 到 256 个可见 ASCII 字符。");
    }

    const snapResponse = await this.safeLoopbackFetch(`${parsed.origin}/api/ui/snapshot`, {
      headers: { authorization: `Bearer ${cleanToken}` },
    });
    if (!snapResponse.ok) {
      const body = (await snapResponse.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? `无法连接本地宿主（HTTP ${snapResponse.status}）。`);
    }
    const snapshot = (await snapResponse.json()) as UiSnapshot;
    if (snapshot.version !== 1 || typeof snapshot.hostId !== "string") {
      throw new Error("目标服务返回了不兼容的 UI 协议版本。");
    }

    const workspacePath = snapshot.workspace?.path ?? parsed.origin;
    const workspaceName = snapshot.workspace?.path
      ? `${basename(snapshot.workspace.path)} (已附着)`
      : `${snapshot.product.title} (${parsed.port})`;
    const now = Date.now();
    const id = `att-${randomUUID().slice(0, 8)}`;
    const entry: DesktopWorkspaceEntry = {
      id,
      name: workspaceName,
      path: workspacePath,
      kind: "attached",
      createdAt: now,
      lastOpenedAt: now,
    };
    const target: ManagedHostTarget = {
      workspaceId: id,
      url: parsed.origin,
      token: cleanToken,
      hostId: snapshot.hostId,
    };
    this.attached.set(id, { entry, target });
    return {
      workspace: entry,
      runtime: {
        workspaceId: id,
        status: "running",
        hostId: snapshot.hostId,
        proxyPath: `/hosts/${encodeURIComponent(id)}`,
      },
    };
  }

  detach(workspaceId: string): boolean {
    return this.attached.delete(workspaceId);
  }

  clear(): void {
    this.attached.clear();
  }
}

import { createHash, timingSafeEqual } from "node:crypto";
import type { MayMcpPrincipal } from "./server-types.js";
import { freezeTree } from "./value-support.js";

/**
 * Simple provisioned-token authentication; not an OAuth authorization server.
 * @experimental
 */
export function createMayMcpBearerAuthenticator(
  grants: readonly { readonly token: string; readonly principal: MayMcpPrincipal }[],
) {
  if (
    grants.length === 0 ||
    grants.length > 256 ||
    grants.some((grant) => !/^[A-Za-z0-9._~+/-]{32,4096}=*$/u.test(grant.token))
  )
    throw new Error("Invalid provisioned MCP bearer grants");
  if (new Set(grants.map((grant) => grant.token)).size !== grants.length)
    throw new Error("Duplicate provisioned MCP bearer token");
  const entries = grants.map((grant) => ({
    hash: createHash("sha256").update(grant.token).digest(),
    principal: freezeTree(structuredClone(grant.principal)),
  }));
  return {
    async authenticate(request: Request): Promise<MayMcpPrincipal | undefined> {
      const header = request.headers.get("authorization");
      if (header === null || !/^Bearer [^\s]{32,4096}$/iu.test(header)) return;
      const hash = createHash("sha256").update(header.slice(7)).digest();
      return entries.find(
        (entry) =>
          timingSafeEqual(hash, entry.hash) &&
          (entry.principal.expiresAt === undefined || entry.principal.expiresAt > Date.now()),
      )?.principal;
    },
    revoke(token: string) {
      const hash = createHash("sha256").update(token).digest();
      for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index];
        if (entry !== undefined && timingSafeEqual(hash, entry.hash)) entries.splice(index, 1);
      }
    },
  };
}

export function label(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 2048 && !/[\u0000-\u001f\u007f]/u.test(value);
}

export function validatePrincipal(principal: MayMcpPrincipal, workspaceId: string): void {
  if (
    !label(principal?.id) ||
    principal.workspaceId !== workspaceId ||
    (principal.expiresAt !== undefined &&
      (!Number.isSafeInteger(principal.expiresAt) || principal.expiresAt <= Date.now()))
  )
    throw denied();
}

export function denied(): Error {
  return new Error("MCP export not authorized, expired or failed");
}

export function bounded<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(denied());
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      signal.removeEventListener("abort", abort);
      abort();
      return;
    }
    void Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return work();
      })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

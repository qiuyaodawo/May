import { serveStdio, StdioServerTransport, type StdioServerHandle } from "@modelcontextprotocol/server/stdio";
import { denied, validatePrincipal } from "./server-auth.js";
import { createServerFactory } from "./server-handlers.js";
import { createServerHttp, resolveServerOptions } from "./server-http.js";
import type { MayMcpPrincipal, MayMcpServerOptions } from "./server-types.js";
import { freezeTree } from "./value-support.js";

export { createMayMcpBearerAuthenticator } from "./server-auth.js";
export type {
  MayMcpExportContext,
  MayMcpPrincipal,
  MayMcpPromptExport,
  MayMcpResourceExport,
  MayMcpServerOptions,
  MayMcpToolExport,
} from "./server-types.js";

/**
 * Independent opt-in export surface. Does not listen, load workspace tools or inspect Sessions.
 * @experimental
 */
export function createMayMcpServer(options: MayMcpServerOptions) {
  const configuration = resolveServerOptions(options);
  const lifetime = new AbortController();
  const stdio = new Set<StdioServerHandle>();
  const { workspaceId } = options;
  const factory = createServerFactory(options, lifetime.signal, configuration.timeout);
  const http = createServerHttp(options, configuration, lifetime.signal, factory);
  return {
    fetch(request: Request): Promise<Response> {
      return http.fetch(request);
    },
    /** Local launcher supplies the authenticated principal. No remote identity is accepted from stdin. */
    serveStdio(
      principal: MayMcpPrincipal,
      transport = new StdioServerTransport(undefined, undefined, { maxBufferSize: 1024 * 1024 }),
    ) {
      lifetime.signal.throwIfAborted();
      validatePrincipal(principal, workspaceId);
      if (stdio.size >= 16) throw denied();
      const captured = freezeTree(structuredClone(principal));
      const handle = serveStdio(() => factory(captured), {
        transport,
        legacy: options.legacy === "stateless" ? "serve" : "reject",
        onerror() {},
      });
      const owned = {
        async close() {
          stdio.delete(owned);
          await handle.close();
        },
      };
      stdio.add(owned);
      return owned;
    },
    async close() {
      lifetime.abort("May MCP export server closed");
      await Promise.allSettled([http.close(), ...[...stdio].map((handle) => handle.close())]);
    },
  };
}

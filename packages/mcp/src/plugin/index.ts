import { join } from "node:path";
import { omitUndefined } from "@sortedyuan/may/core";
import { definePlugin, defineService } from "@sortedyuan/may/plugin";
import { hostTracer, services } from "@sortedyuan/may/services";
import {
  openMcpClientPool,
  KeyringMcpCredentialStore,
  McpOAuthManager,
  McpTaskJournal,
  McpInteractionBroker,
  type McpClientPool,
  type McpOAuthManagerOptions,
  type OpenMcpClientPoolOptions,
} from "../index.js";

/** @experimental */
export const mcpService = defineService<McpClientPool>({ id: "may.mcp", version: "1.0.0", scope: "application" });
/** @experimental */
export const mcpHostService = defineService<McpClientPool>({
  id: "may.workspace-mcp",
  version: "1.0.0",
  scope: "host",
});

/** @experimental */
export interface McpPluginOptions extends OpenMcpClientPoolOptions {
  readonly dataDirectory?: string;
  readonly oauthOptions?: McpOAuthManagerOptions;
  readonly enableInteractions?: boolean;
  readonly open?: (options: OpenMcpClientPoolOptions) => Promise<McpClientPool>;
}

function configuredOptions(options: McpPluginOptions): OpenMcpClientPoolOptions {
  return {
    ...options,
    ...(options.enableInteractions === true && options.interactions === undefined
      ? { interactions: new McpInteractionBroker() }
      : {}),
    ...(options.dataDirectory === undefined
      ? {}
      : {
          ...(options.taskJournal === undefined && options.servers.some((server) => server.tasks)
            ? {
                taskJournal: new McpTaskJournal(
                  new KeyringMcpCredentialStore(join(options.dataDirectory, "mcp-tasks")),
                ),
              }
            : {}),
          ...(options.oauth === undefined &&
          options.servers.some((server) => server.transport === "streamable-http" && server.auth !== undefined)
            ? {
                oauth: new McpOAuthManager(
                  new KeyringMcpCredentialStore(join(options.dataDirectory, "mcp-credentials")),
                  options.oauthOptions,
                ),
              }
            : {}),
        }),
  };
}

/** @experimental */
export function createMcpPlugin(options: McpPluginOptions) {
  return definePlugin({
    id: "may.mcp",
    version: "1.0.0",
    scope: "application",
    provides: [mcpService],
    requires: [{ service: services.toolSources }],
    optional: [{ service: services.tracer }],
    async setup(context) {
      const pool = await (options.open ?? openMcpClientPool)({
        ...configuredOptions(options),
        ...omitUndefined({ tracer: context.optional(services.tracer) }),
        signal: context.signal,
      });
      context.defer(() => pool.close());
      context.provide(mcpService, pool);
      context.defer(
        context
          .get(services.toolSources)
          .add(() => pool.tools, { id: context.pluginId, pluginOrder: context.pluginOrder }),
      );
    },
  });
}

/** @experimental */
export function createMcpHostPlugin(options: McpPluginOptions) {
  return definePlugin({
    id: "may.workspace-mcp",
    version: "1.0.0",
    scope: "host",
    provides: [mcpHostService],
    optional: [{ service: hostTracer }],
    async setup(context) {
      const pool = await (options.open ?? openMcpClientPool)({
        ...configuredOptions(options),
        ...omitUndefined({ tracer: context.optional(hostTracer) }),
        signal: context.signal,
      });
      context.defer(() => pool.close());
      context.provide(mcpHostService, pool);
    },
  });
}

/** @experimental */
export function createSharedMcpPlugin(pool: McpClientPool) {
  return definePlugin({
    id: "may.mcp",
    version: "1.0.0",
    scope: "application",
    provides: [mcpService],
    requires: [{ service: services.toolSources }],
    setup(context) {
      context.provide(mcpService, pool);
      context.defer(
        context
          .get(services.toolSources)
          .add(() => pool.tools, { id: context.pluginId, pluginOrder: context.pluginOrder }),
      );
    },
  });
}

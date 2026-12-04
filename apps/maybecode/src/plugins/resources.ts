import { composeDefaultPlugins, type AnyPlugin, type PluginHost } from "@sortedyuan/may/plugin";
import {
  createMcpHostPlugin,
  createSharedMcpPlugin,
  mcpHostService,
  type McpPluginOptions,
} from "@sortedyuan/mcp/plugin";
import {
  createObservabilityHostPlugin,
  createSharedObservabilityPlugin,
  observabilityHostService,
} from "@sortedyuan/observability/plugin";
import type { MaybeCodeObservabilityOptions } from "../configured-resolvers.js";
import { maybeCodeMcpLoginHint } from "../mcp-auth.js";

export function createMaybeCodeResourcePlugins(options: {
  readonly dataDirectory: string;
  readonly observability: false | MaybeCodeObservabilityOptions;
  readonly mcp: false | McpPluginOptions;
}): AnyPlugin[] {
  return [
    ...(options.observability === false
      ? []
      : [
          createObservabilityHostPlugin({
            ...options.observability,
            dataDirectory: options.dataDirectory,
            resourceAttributes: { "service.name": "maybecode" },
          }),
        ]),
    ...(options.mcp === false || options.mcp.servers.length === 0
      ? []
      : [
          createMcpHostPlugin({
            ...options.mcp,
            dataDirectory: options.dataDirectory,
            oauthOptions: { loginHint: maybeCodeMcpLoginHint, ...options.mcp.oauthOptions },
          }),
        ]),
  ];
}

export function createMaybeCodeSharedPlugins(host: PluginHost, selected: readonly AnyPlugin[]): AnyPlugin[] {
  return composeDefaultPlugins(
    [
      ...(host.provides(mcpHostService) ? [createSharedMcpPlugin(host.get(mcpHostService))] : []),
      ...(host.provides(observabilityHostService)
        ? [createSharedObservabilityPlugin(host.get(observabilityHostService))]
        : []),
    ],
    selected,
  );
}

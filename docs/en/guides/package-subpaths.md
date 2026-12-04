# Migrate component imports to public subpaths

**English** | [简体中文](../../zh-CN/guides/package-subpaths.md)

Use this guide when upgrading an application or plugin that imports the component
packages in the table. This is a breaking package-path change. The current
workspace provides the subpaths below; registry consumers need published versions
containing those exports. Check the destination package's changelog before upgrading.

| Previous import                             | Public import path                                 |
| ------------------------------------------- | -------------------------------------------------- |
| `@sortedyuan/may/config`                    | `@sortedyuan/config`                               |
| `@sortedyuan/may/goals`                     | `@sortedyuan/goals`                                |
| `@sortedyuan/may/goals/plugin`              | `@sortedyuan/goals/plugin`                         |
| `@sortedyuan/may/history-memory`            | `@sortedyuan/history-memory`                       |
| `@sortedyuan/may/application/git-workspace` | `@sortedyuan/git-workspace`                        |
| `@sortedyuan/may/core/plugins`              | `@sortedyuan/may/plugin/built-ins`                 |
| `@sortedyuan/may/context/model-summarizer`  | `@sortedyuan/may/context`                          |
| `@sortedyuan/may/session/catalog`           | `@sortedyuan/may/session`                          |
| `@sortedyuan/application`                   | `@sortedyuan/may` or `@sortedyuan/may/application` |
| `@sortedyuan/core`                          | `@sortedyuan/may/core`                             |
| `@sortedyuan/context`                       | `@sortedyuan/may/context`                          |
| `@sortedyuan/session`                       | `@sortedyuan/may/session`                          |
| `@sortedyuan/permissions`                   | `@sortedyuan/may/permissions`                      |
| `@sortedyuan/skills`                        | `@sortedyuan/may/skills`                           |
| `@sortedyuan/file-storage`                  | `@sortedyuan/may/storage`                          |
| `@sortedyuan/plugin`                        | `@sortedyuan/may/plugin`                           |
| `@sortedyuan/plugin-services`               | `@sortedyuan/may/services`                         |
| `@sortedyuan/goal`                          | `@sortedyuan/goals`                                |
| `@sortedyuan/plugin-goals`                  | `@sortedyuan/goals/plugin`                         |
| `@sortedyuan/plugin-history-memory`         | `@sortedyuan/history-memory`                       |
| `@sortedyuan/provider-<protocol>`           | `@sortedyuan/providers/<protocol>`                 |
| `@sortedyuan/plugin-delegation`             | `@sortedyuan/coordination/delegation`              |
| `@sortedyuan/plugin-mcp`                    | `@sortedyuan/mcp/plugin`                           |
| `@sortedyuan/plugin-observability`          | `@sortedyuan/observability/plugin`                 |
| `@sortedyuan/plugin-agent-adapters`         | `@sortedyuan/gateway/adapters`                     |
| `@sortedyuan/plugin-agent-adapters/rpc`     | `@sortedyuan/gateway/rpc`                          |
| `@sortedyuan/plugin-delivery`               | `@sortedyuan/gateway/delivery`                     |
| `@sortedyuan/plugin-web-api`                | `@sortedyuan/gateway/web-api`                      |
| `@sortedyuan/keybindings`                   | `@sortedyuan/tui/keybindings`                      |
| `@sortedyuan/plugin-models`                 | `@sortedyuan/may/services/models`                  |
| `@sortedyuan/plugin-runtime`                | `@sortedyuan/may/services/runtime`                 |
| `@sortedyuan/plugin-permissions`            | `@sortedyuan/may/services/permissions`             |
| `@sortedyuan/plugin-skills`                 | `@sortedyuan/may/services/skills`                  |
| `@sortedyuan/plugin-coordination`           | `@sortedyuan/coordination/plugin`                  |
| `@sortedyuan/session-tools`                 | `@sortedyuan/may/session/tools`                    |

Use `@sortedyuan/config/schema` for the shared JSON Schema and
`@sortedyuan/may/session/file-store` for the file-backed Session store.
The `plugin-services/models`, `runtime`, `permissions` and `skills` suffixes become
`may/services/models`, `runtime`, `permissions` and `skills`. Provider protocols are
`openai`, `openai-compatible`, `anthropic`, `gemini`, `deepseek`, `kimi` and `zhipu`.
The OpenAI-compatible HTTP helpers use `@sortedyuan/providers/openai-compatible/http`.
The RPC example uses `@sortedyuan/gateway/examples/rpc-file-agent`.

1. Replace the previous dependencies in `package.json` with the destination packages,
   selecting versions that include these exports. Use the package name as the dependency
   key, such as `@sortedyuan/goals` for `@sortedyuan/goals/plugin`.
2. Update source imports, reexports, module-resolution calls, and configured module
   specifiers. Plugin factories still return `PluginDefinition` objects; a configured
   plugin module must export such an object.
3. Reinstall dependencies and update the consuming project's lockfile. Rebuild the
   application and any plugin packages that import these APIs.
4. Verify plugin activation, resource cleanup and resumed Session state in the
   consuming application. The [plugin guide](plugins.md) describes these lifecycles.

For example, an application supplies its actual Model as `model` and its open
Session as `session` when using these snippets:

```ts
import { createModelPlugin } from "@sortedyuan/may/services/models";
import { createSessionHistoryTool } from "@sortedyuan/may/session/tools";

const plugin = createModelPlugin({ create: () => model });
const historyTool = createSessionHistoryTool({ source: session });
```

The `@sortedyuan/may/services` entry exports service tokens, registries and factory metadata.
Import component factories through their subpaths. Plugins retain independent IDs,
configuration, activation and replacement behavior. Retain explicit plugin IDs in
application configuration when reopening existing Sessions.

The [release list](../../../scripts/release-packages.json) contains 19 packages,
including `@sortedyuan/lsp-tools`.
Telegram and Feishu channels are internal modules of MaybeClaw. Repository verification includes
`pnpm release:check`, `pnpm test:package:release` with an external directory, and
`pnpm test:package:plugin`, which installs tarballs outside the repository and runs
the public-subpath tests. See [release verification](npm-release.md) for commands.

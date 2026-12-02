# @sortedyuan/may/services/permissions

**English** | [简体中文](permissions.zh-CN.md)

`createPermissionPlugin({ id?, create, dispose? })` provides
`services.permissionPolicy`. `create(context)` returns the actual permission policy
for one Application. Optional `dispose(policy)` and `context.defer()` own cleanup.
An existing policy with no disposer remains caller-owned.
Typed `config`, `configSchema`, dependencies, `requiresHooks`, `state`, and `version`
are supported through [`PluginFactoryMetadata`](README.md).
Configuration is validated before resources are acquired; `create(context)` can
read declared services and persistent state.

Application keeps approval requests, durable permission events and its
`PermissionToolExecutor`; policy evaluation resolves the currently enabled service.
One plugin supplies the policy. Duplicate providers fail before setup.

Tests evaluate policies against real file resources and verify independent scope
cleanup: `pnpm --filter @sortedyuan/may test`.

`resolveApproval(requestId, "deny", { feedback })` saves nonblank feedback in
the approval event and gives the model a structured permission denial.

`createDeclarativePermissionPolicy({ rules })` matches tool names, paths, and
commands. A matching deny wins. Other decisions follow rule order.
`createPlanModePermissionPolicy()` allows trusted read effects and approves
file writes only when a host-registered writer supplies all affected paths and
each path matches the configured plan file or directory.

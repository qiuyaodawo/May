# @sortedyuan/may/application

`AgentApplication.continue(options)` continues the current context with the same
run lifecycle and persistence as `submit()`, without adding a user message.
It implements `ContinuableAgentController`; `retry()` retains its failed-run check.
External components can use this API without changing Agent internals. See
[Goals](../../../../docs/en/guides/goals.md).

`AgentApplication` implements `SteerableAgentController`. Use
`steer({ input, inputId?, runId? })` for durable FIFO input at the next complete
Step, and `listSteeringInputs()` for `pending`, `delivered`, `idle`, or
`cancelled` status. The host starts idle input with
`startSteeringInput(inputId, options?)`, which returns an ordinary `AgentRun` and
accepts Run options such as `shouldYield` and `signal`. Cancellation preserves
undelivered records; it never starts a subsequent Run automatically. Steering
while an operation starts or context compaction is active is rejected.
`cancelSteeringInputs(reason?)` durably cancels every pending or idle input and
preserves delivered input. A host-wide stop calls both `cancel(reason)` and
`cancelSteeringInputs(reason)` so idle follow-up work is also cancelled.
`submit()` and `continue()` use `SessionSubmitOptions` and
`SessionContinueOptions`. Custom `stepInputSource` callbacks are rejected before
execution; application input is accepted through `steer()` for durable history.
Direct `May.run()` and `May.continue()` continue to accept custom sources.

Pass `skills: SkillRegistry` to `defineAgent()` / `AgentApplication.open()` for
catalog guidance, `skill_read` and durable activation. `activateSkill(name)`
activates while idle; model activation uses the normal permission/tool path.
See [Agent Skills](../../../../docs/en/guides/skills.md).

Headless lifecycle components for composing a May Agent product.

Pass `permissionRuleStore` to `AgentApplication.open()` or `defineAgent()` to
reuse persistent permission rules across applications and process restarts.
The caller owns the store and its lifetime. Scoped policies supply a trusted
`persistent: { scopeId, description }` range and a stable `grantKey`.
`resolveApproval(id, "allow-persistent", { createdBy, expiresAt? })` saves the
rule before tool execution; the host supplies `createdBy` from the operator
identity. `listPermissionRules(scopeId?)`,
`createPermissionRule(check, { decision, createdBy, expiresAt? })` and
`revokePermissionRule(id)` expose rule management. `AgentWorkspace` forwards
these operations to its current application. Rule changes and use are durable
Session evidence and do not enter model Context. Session forks evaluate the
rules in their configured store using the new host scope.
`createPermissionRuleFrom(sourceId, { decision, createdBy, expiresAt? })` creates
a new allow or deny rule for an existing trusted range, preserving its scope,
tool definition identity and grant key. The host verifies management authority
over the source rule before exposing this operation to an operator.

`AgentWorkspace.readSessionHistory(id)` reads a catalog-owned session without
activating it, including while another session runs. Stores must provide the
optional non-repairing `inspect(id)` operation. The workspace does not fall back
to `read()` or create another application for browsing.

`AgentDefinition` captures reusable Agent behavior and policy separately from
Session infrastructure. Create one with `defineAgent({ model, tools,
instructions, permissionPolicy, ... })`, then call
`definition.open({ store, sessionId?, resume?, metadata?, contextMetadata? })`
for each Session. Every call creates an independent `AgentApplication`.

Open with `fork: { sessionId, positionSeq }` to restore a selected successful
request into an independent Session. `branchPositions()` exposes exact settled
positions. The application saves the boundary after its Run scope closes and
pending state writes complete. Skills activation is restored automatically;
hosts can call `saveBranchPosition(runId, { allowYielded: true })` after verifying
that a scheduler-yielded request completed and saving their final state.
additional application state keys require `forkStateKeys`, and plugin state
requires `forkPluginIds`. `forkStateTransform(key, value)` adapts declared state
to the new environment, including workspace-relative resource locations.
Permissions, active resources and queued input are
created independently.

`AgentWorkspace.readSessionBranchTree()` returns durable Session lineage and
positions. `forkSession(sourceId, positionSeq, { workspace?, metadata? })` opens
and activates the new Session using the same `openApplication` factory. Its
selection contains `fork`, `workspace` and `metadata`, allowing the host to
rebuild tools and instructions for another worktree. `workspacePaths` optionally
lists related workspaces whose Sessions share discovery, history, rename, delete
and branch operations. Resume passes the saved workspace to the application
factory; `workspace` reflects the active application.

```ts
import { defineAgent } from "@sortedyuan/may/application";

const agent = defineAgent({
  model,
  tools,
  instructions,
  permissionPolicy,
});

const application = await agent.open({
  store,
  metadata: { workspace: process.cwd() },
});
```

The tools iterable is consumed and snapshotted when the definition is created,
so later registry or array membership changes do not alter it. Original Tool
identity is deliberately preserved for identity-keyed metadata; descriptor
fields are readonly, and descriptor/parser/executor references must remain
stable. Other collaborators are not cloned. In particular, a stateful
`Model`, `ContextFactory`, `ToolExecutor`, `ToolScheduler`, or policy captured
by a definition remains caller-owned and is shared by applications opened from
that definition; the caller must ensure any required concurrency and
isolation.

## Plugins and lifecycle Hooks

Definitions and direct applications accept `plugins`, `pluginHookTimeoutMs`,
and `onPluginHookError`. The plugin composition is snapshotted by the definition;
each application creates its own application, session, and Run scopes.
`applicationServices` exposes typed service tokens for the model, Context factory,
session store, permissions, tools, executor, scheduler, tracer, and Runtime factory.
Changes to assembled instruction sources invalidate the current Context's provider
token measurement. Subsequent inspection estimates the current content until new
provider usage is recorded.
Options are adapted into component plugin factories. Supplying an option and a
plugin that both provide the same base service fails before setup.
`getService(token)` reads an enabled service from the session scope.

`@sortedyuan/may/services` exports the same base tokens and ordered contribution
registries. Multiple plugins register tool and instruction sources, Model wrappers,
and Context wrappers, with explicit `order` and `context.pluginOrder`. Each
Application has independent registries; Models and Context factories are wrapped
when its Runtime is created. Base tokens retain their original component instances.
`contextOptions` accepts a configuration object or a callback receiving the effective
Model, including its wrappers. Tools are checked for duplicate names during opening
and captured again for each Run.
Optional `modelInfo` describes the active Model; its fields are included in Runtime
trace attributes. Model factories provide this service alongside their actual instance.
The standard `may.model` labels use this service. Missing metadata keeps these
labels absent, including after plugin replacement; other trace attributes are preserved.

`applicationServices.execution`, `.history` and `.state` provide typed `get()`
accessors for `ApplicationExecution`, `ApplicationHistory` and `ApplicationState`.
Execution exposes Session identity, running status, submit/continue and approval
resolution. History exposes queries, recoveries and branch positions; state exposes
acknowledged `recordState()` writes. `applicationServices.application` provides an
`ApplicationFacade` combining these interfaces with scoped service lookup.
Views are frozen and use the current Application on every call, including after
plugin replacement. Access before Application creation and after closure fails
immediately. History and state remain available during close Hooks and resource
cleanup; new execution is rejected as soon as closing starts. The host owns
closing, plugin updates and skill activation. Plugins
declare the services they use and register resources with `context.defer()`.
Builtin Model, permissions, Context/Runtime/tools and Skills factories
live in `@sortedyuan/may/services/models`, `@sortedyuan/may/services/permissions`,
`@sortedyuan/may/services/runtime`, and `@sortedyuan/may/services/skills`.
Direct options retain their caller ownership semantics.

`applicationHooks` covers application creation and closing, durable input,
compaction, approval, and recovery. Creation and closing events include Session
plugins and all ancestor handlers, ordered by their declared priorities. Session
state and services are prepared before `application.beforeCreate` executes.
Core `runtimeHooks` covers Run, Step, Context,
model, and tool execution. Transformation handlers run in sequence; observation
handlers can choose isolation and report their failures through
`onPluginHookError`. Plugin application and session state is persisted with its
version and restored or migrated during resume.

Manual and automatic compaction save `context.compacted` and call the
controller's `commitCompaction(result)` before notifying `compactionCompleted`.
A persistence failure restores the previous Context. A completion Hook failure
propagates while preserving the saved view, so the active Context and Session
resume use the same messages. Custom controllers with rollback support should
also implement the commit boundary.

`updatePlugins(plugins, { cancelActive? })` validates the complete composition,
waits for the current operation boundary, saves and closes the previous Runtime,
updates plugin resources, and creates a replacement Runtime. `cancelActive: true`
cancels the current operation before the update. Runs remain unavailable during
the change. Newly created plugins receive `application.created` again to attach to
the existing Application. A replacement initialization failure can be repaired with another
`updatePlugins()` call. Application closing waits for active work and closes the
Runtime before disposing plugin resources; option-provided collaborators remain
caller-owned.

See the [English plugin guide](../../../../docs/en/guides/plugins.md) and
[Chinese plugin guide](../../../../docs/zh-CN/guides/plugins.md) for dependency
declarations, Hook registration, configuration, state migration, and cleanup.

`AgentApplication` owns one durable session: it creates or resumes the runtime,
relays run and approval events, serializes active-run state, persists context
compaction, and closes outstanding work safely. Prompts, tools, permission policy
and optional tool-presentation metadata are injected by the product.

`recordState(key, value)` persists product-owned session state, including from a
tool during a Run. Closing blocks new agent operations while allowing lifecycle
handlers and settling work to finish their state writes; closing awaits accepted
writes, and completed closing rejects subsequent writes.
Pass `sessionHistory: { retrieval: true }` to also expose
bounded `session_history_search` and chunked `session_history_read` alongside
`session_history`. These tools only access this application's session.

Call `AgentApplication.open()` directly when reusable definition/open
separation is unnecessary. It accepts any `Iterable<Tool>` and snapshots it
during opening. It also accepts an optional `toolScheduler` and forwards it to
the Core runtime; definitions capture the same option as reusable policy.

Definitions and direct applications also accept an optional Core `tracer` and
content-free `traceAttributes`. The tracer is forwarded to Core and the
permission executor; Run handles expose their `traceContext`, and Sessions add
their id as an attribute. A tracer is a caller-owned shared collaborator:
closing an application does not flush or shut it down. Standard processors and
exporters live in `@sortedyuan/observability`.

`AgentWorkspace` adds a session catalog, auto-resume, session switching and a
serialized application-transition primitive. Products retain their own model
profiles and can use `transitionApplication` to rebuild the same session after a
model/configuration change. Product-only mutations that do not rebuild the
runtime can use `runStateTransition` so they share the same FIFO queue as
session operations.

`AgentApplication.getOptionalService(token)` queries a supplied plugin service
and returns `undefined` when it is absent. `responseFormat` configures Core's
provider-neutral structured output. Tracer delegation forwards independent
metric records and always associates Runs with their Session ID. See
[model capabilities and execution diagnostics](../../../../docs/en/guides/model-telemetry-integration.md).

`AgentApplicationOptions.beforeToolExecute(execution)` runs after permission
approval and before the selected tool executor. It can await host preparation
without replacing an executor supplied by a plugin. Throw `FatalToolExecutionError`
when a failed check must terminate the Run. Cancellation is checked again before
execution. Delegated applications require the same callback when sharing preparation.

`@sortedyuan/may/application/git-workspace` provides the Node.js `ProjectGitWorkspace`
component for default project Git management, initial and complete-request file
checkpoints, current branch status, structured diffs, reviewed restoration,
and durable worktree management. Hosts supply project commit authorization
through `authorizeCommit`. See [Git workspaces and file checkpoints](../../../../docs/en/guides/git-workspaces.md).

This package owns orchestration, not product policy. Callers still choose the
prompt, tools, permissions, Context strategies, model/provider configuration,
and UI. Its current `0.1.0` surface is a developer-preview API.

```ts
import { AgentWorkspace } from "@sortedyuan/may/application";

const workspace = await AgentWorkspace.open({
  workspace: process.cwd(),
  store,
  catalog,
  autoResume: true,
  openApplication: ({ sessionId, resume }) =>
    agent.open({
      store,
      metadata: { workspace: process.cwd() },
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(resume ? { resume: true } : {}),
    }),
});
```

## Shadow Git snapshots and context options

`openShadowGitSnapshotStore({ workspace, storageDirectory })` from
`@sortedyuan/may/application/git-workspace` stores snapshots outside the source
repository. `capture()` returns a Git tree hash and `diff()` compares snapshots.
`stageRevert(tree, paths)` applies file versions from a snapshot.
`clearRevert(staged)` restores the original versions, while `commitRevert(staged)`
keeps the applied versions. The active revert belongs to the store instance.
The store uses a separate Git index and writes only regular files.

Enable `incrementalInstructions` to append instruction changes chronologically
and refresh the stable prefix on committed compaction. Enable
`emergencyOverflowRecovery` to shrink older messages after an HTTP 400
context-length error before the provider streams content. With
`createContextCheckpointPlugin()`, the model can replace exploratory messages
with a report while retaining the original messages in session history.

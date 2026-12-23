# @sortedyuan/coordination

Developer-preview coordination above `@sortedyuan/may/application`. One durable coordinator
owns pipelines, DAGs, parallel reduction, delegation, peer messaging and handoffs.
Execution can use local agents or independent remote leaf workers; this is not a
high-availability or multi-writer scheduler.

`@sortedyuan/coordination/plugin` exports `createCoordinationPlugin` and
`coordinationService` for host-owned runtime creation, restoration and cleanup.
See the [plugin reference](docs/plugin.md).

`@sortedyuan/coordination/delegation` provides configured subagents, budgets and
task tools. See the [delegation reference](docs/delegation/README.md) and its
[Chinese version](docs/delegation/README.zh-CN.md).

Root exports:

- `CoordinationRuntime.create()` / `.resume()`: exclusively open a coordination;
- `start()`, `wait()`, `snapshot()`, `events`, `cancel()`, `resolveApproval()`,
  `resolveRecovery()`, `retryTask()`, `rewriteGraph()` and `close()` on the runtime;
- `createApplicationAgent()`: adapt an `AgentDefinition` or per-turn definition
  factory and Session store; opt into `delegate_tasks` with `delegation: true`,
  `send_message` / `wait_for_messages` with `messaging: true`,
  or `handoff_task` with `handoff: true`;
- `pipeline()` and `parallelTasks()`: construct ordinary task graphs;
- `validateCoordinationSnapshot(snapshot, id)`: validate persisted state before host-specific recovery decisions;
- `InMemoryCoordinationStore` and the public contracts;
- `FileSharedBudget`: durable local model-call reservations/accounting;
- `FileArtifactStore`: immutable, scoped UTF-8 artifacts;
- `TaskWorkspaceManager`: filtered per-task file copies and read-only change manifests.
- `WorktreeTaskWorkspaceManager`: per-task Git worktrees, unified patch capture, and merge previews that retain the task branch on conflict. Start with a committed base and a state directory outside the source checkout.
- `createStreamConcurrencyLimiter()` and `createStreamConcurrencyModel()`: share a limit across models for one provider. A slot is held while iterating the model stream and released before downstream tool execution.

`FileCoordinationStore` is exported through `@sortedyuan/coordination/file-store`.
Journal inspection and writes coordinate across processes through permanent
`.access` and `.access.gate` files beside their journals. Their first creation requires directory
write permission; later inspections use read-only handles. Upgrade all sharing
processes together and initialize access files before granting read-only monitoring
access, as described in the [storage guide](../../docs/en/guides/coordination.md#storage-bounds-and-checkpoints).

Hosts that own persistent Agent conversations can implement `CoordinationAgent`
with `coordinationInput(execution)` and
`createCoordinationTools(context, onYield)`. These helpers preserve dependency,
mailbox, and handoff input conventions and supply the existing delegation,
messaging, and handoff tools. The host must serialize each conversation, pass
the yield signal to its Agent runtime, and inspect durable outcomes in `recover`.
Cancelling a pending permission request establishes that its tool did not start;
other interrupted tool effects still require durable evidence.

`createAttachedApplicationAgent({ mode: "continue", ... })` assigns the first
continuation its stable dispatch/turn identity. Session persists that identity
before execution; subsequent turns use identified inputs. The adapter obtains
Run outcomes through `inspectSessionRunOutcome()` from `@sortedyuan/may/session`.
Its `recoveryVersion: 1` is saved with each dispatch. Old dispatched continuations
without a durable identity require a verified recovery finding. Previously queued
tasks adopt the current recovery protocol when dispatched. Hosts wrapping an
adapter must preserve its `recoveryVersion` alongside its execution methods.

`CoordinationWorker` and `createRemoteAgent` use `@sortedyuan/coordination/remote`.

Opening does not execute agents. `wait()` starts scheduling and resolves when no
execution or batch timer remains active, **including recovery-blocked graphs**. Always inspect
the returned statuses. A dependency must complete successfully before its consumer
runs; unrelated branches continue after a failure. Each task controller uses an independent
Session and at most one identified input/Run per turn. Delegation atomically creates
independent children and a wait condition. Core yields only after the full tool
step is settled and persisted, freeing the slot. By default the parent wakes in a new turn
with all child outcomes, including failures. No automatic model/tool retries are added
by coordination; injected providers may still have their own retry policies.

The `delegate_tasks` description specifies standalone briefs with the goal,
context, file ownership, constraints, expected evidence and report format.

Set `delegationOptions.waitPolicy` on a delegating application adapter to expose
`all`, `any`, `first-success` and `batch`. Use `wait_for_delegated_tasks` to collect
outstanding results. Set `partialResults: true` on a worker with a definition factory
to expose `submit_result`. A parent with `authorizeContinuation` permission can
continue a verified partial result in the same Session. See the
[wait and stage guide](../../docs/en/guides/coordination.md#collect-results-in-stages).

With `backgroundDelegation: true`, an application adapter also supplies
`check_delegated_task` and `steer_delegated_task`. A `delegate_tasks` call with
`background: true` returns task IDs without yielding or waiting. Children can
continue after a successful parent turn and use the scheduler's available slots.
Steering targets only running direct children and requires the host's
`authorizeSteering` policy. `createDelegatedTaskTools(context)` exposes the same
check and steer tools to host-managed adapters.
Its host-provided guidance and authorized roles remain optional contributions;
hosts provide their workspace rules and task limits through their instructions.

Task limits, concurrency and the coordination deadline are host-enforced.
`limits.runBudget` applies to each Run; it is not a shared token/cost allowance.
Delegation requires an explicit `authorizeDelegation` policy in addition to tool
permissions. Defaults limit nesting to 4 levels and each task to 16 turns.
Peer messages require `authorizeMessage`, also default-deny. Envelopes and command
receipts are committed atomically; sender identity is host-stamped. An immutable
inbox is reserved before each turn's dispatch. Sending does not interrupt a Run;
an explicit message wait yields its slot and wakes on pending mail. Acceptance
does not prove reading or successful processing. Defaults cap the entire graph at
1,024 messages, with 16,384 UTF-8 bytes of text per message. By default empty
mailboxes can leave all tasks waiting even after `wait()` returns. Set
`policy.canSendToWaitingTask(sender, recipient)` to identify potential senders
and let a waiter resume with an empty inbox when none can reply or the message
quota runs out. Each send still requires `authorizeMessage`. See the
[peer messaging guide](../../docs/en/guides/coordination.md#peer-messages-and-task-mailboxes).

Handoff transfers one logical task to a different agent, preserving its id, graph
edges and ownership but creating fresh Session/dispatch identities. Only an
explicit summary, the original input and static dependency answers reach the new
controller; history and approvals are not inherited. A persisted intent plus a
safe source yield must precede activation. `authorizeHandoff` is default-deny and
rechecked at target dispatch, along with task and parent-delegation policies.
No active child/wait or pending mail may overlap a handoff. New messages to a
pending transfer are rejected. Defaults allow 4 handoffs per task and 16,384 UTF-8
bytes per summary; handoffs also consume the existing task turn allowance.

The host must supply a versioned authorization policy, safe agent configurations
and an execution isolation policy. Independent Contexts are not OS sandboxes.

Durable dispatch identities precede execution. On resume, the Application adapter
reads Session evidence and does not re-submit existing inputs. Unknown effects
require explicit host reconciliation. File journals use exclusive `.lock` files,
fsync before acknowledgement, and a default 64 MiB log-size limit. A crashed
writer's lock is never automatically stolen. Keep both coordination and Session
storage durable; see the guide for recovery steps and storage ownership.

Host-authorized retries create fresh attempts without replaying old Sessions.
Atomic graph edits apply only to never-submitted nodes, not active/uncertain work.
Shared budgets reserve and account locally at the provider boundary; they are not
a distributed global budget service or a hard external billing cap. Resource
copies are not process sandboxes and never merge back automatically. Remote leaf
workers own their local dispatch evidence and Session execution; the coordinator
remains the sole scheduler. No automatic coordinator failover is provided.

MaybeCode's team CLI composes local agents with configurable plans, isolated copies,
shared budgets, artifacts, structured verification and explicit host recovery.
It defaults to read-only; `--mode coding` allows role-scoped private-copy edits.
Only a separately reviewed patch and exact host confirmation can apply source
changes, never an automatic merge. `--allow-checks` independently authorizes exact
test processes, which are not OS-sandboxed. The CLI exposes no arbitrary Shell or
MCP tools, remote-worker hosting, or multi-agent TUI. Single-Agent behavior is
unchanged unless the host supplies `shouldYield`.

See the [English guide](../../docs/en/guides/coordination.md) or
[简体中文指南](../../docs/zh-CN/guides/coordination.md) for a complete example and
the supported recovery/control contract.

Further guides (English / 简体中文):

`CoordinationRuntime` accepts optional `tracer` and versioned `telemetry`.
Each dispatch propagates task, coordination and dispatch IDs plus its trace
parent into ApplicationAgent and attached applications. Remote workers validate
the envelope and require supplied IDs to match execution identity; business
request fingerprints exclude telemetry. See
[model and telemetry integration](../../docs/en/guides/model-telemetry-integration.md) /
[模型与遥测组合](../../docs/zh-CN/guides/model-telemetry-integration.md).

- [Resources](../../docs/en/guides/coordination-resources.md) / [共享资源](../../docs/zh-CN/guides/coordination-resources.md)
- [Attempts and graph revisions](../../docs/en/guides/coordination-lifecycle.md) / [Attempt 与任务图修订](../../docs/zh-CN/guides/coordination-lifecycle.md)
- [Remote workers](../../docs/en/guides/coordination-remote.md) / [远程 Worker](../../docs/zh-CN/guides/coordination-remote.md)
- [MaybeCode teams](../../docs/en/guides/maybecode-team.md) / [MaybeCode 团队任务](../../docs/zh-CN/guides/maybecode-team.md)

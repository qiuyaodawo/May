# Delegate work to sub-agents

**English** | [简体中文](../../zh-CN/guides/subagent-delegation.md)

Use sub-agents to assign independent work during an ordinary MaybeCode request.
Delegation is enabled by default in the terminal UI, the Web UI and the headless
controller. The model can call `delegate_tasks`
during an active Run, either following your prompt or choosing to delegate.

The default `guidance: "adaptive"` asks the model to work alone for small or
tightly coupled tasks, batch independent assignments and review prerequisites
before delegating dependent work. It also asks the model to reserve budget for
verification. These instructions leave the decision to the model. They do not
select a CLI team preset. Set `guidance: "baseline"` to omit this strategy advice
while keeping the configured tools and their usage instructions. `guidance`
only changes the prompt. `scheduling.admission` controls whether the host
can accept part of a batch. Each role's `messaging` controls sibling access.

This guide assumes a [configured MaybeCode Session](maybecode.md). It explains
request behavior, roles, file responsibilities, budgets and recovery. The
reusable implementation is in `@sortedyuan/coordination/delegation`; MaybeCode composes that
plugin with the `delegate_tasks` tool from `@sortedyuan/coordination`.

## Request delegated work

1. Open MaybeCode in the workspace you want the Agents to inspect.
2. Send a prompt with independent assignments, file responsibilities and expected
   evidence. For example: “Delegate source inspection and test inspection to
   separate sub-agents. Each must cite files and report verification gaps.
   Combine their findings in the final answer.”
3. Inspect the task tree, child approvals and usage while the request runs.
   Use `/delegations` to inspect its durable state.
4. Review the final answer and child outcomes. Failed children are included in
   the wakeup data so the main Agent can handle them.

## One request, several Runs, one final answer

A user request is one durable coordination graph. The main Session runs the root
task. By default, when the model calls `delegate_tasks`, the tool records the child tasks, the
current Run ends at the next complete Step boundary with `finishReason: "yielded"`,
and the root task releases its concurrency slot. Each child runs in its own Session
with its own Context, Skills and compaction. By default, once every child has a terminal
outcome, the main Session continues with a new Run that receives the child reports
as data and produces the answer the user sees.

With the default policy, when the main Agent or a child calls `delegate_tasks`, the host checks the
shared budget for the entire batch. Each new task needs one model call, and the
parent needs one call to continue. Concurrent batches from the same parent
share its continuation allowance. The main task can use its existing delivery
reserve for this call. With `maxTotalTokens`, each call requires
`reservationTokens`. Both foreground and background delegation use this check.

Insufficient calls or tokens, reaching the delivery time reserve, or a blocked
ledger produce `DELEGATION_NO_CALLS`, `DELEGATION_NO_TOKENS`,
`DELEGATION_NO_TIME` or `DELEGATION_BUDGET_BLOCKED`, respectively.
The rejected batch creates no tasks and does not trigger a yield. The parent
can finish directly within the remaining budget.

Other concurrent tasks must leave capacity for accepted tasks to start and
their parents to continue. Usage excludes these holds until the actual call.
Terminal tasks release unused holds. Queue time still counts, and actual token
usage can exceed the reservation. Cancellation, deadlines and a blocked ledger
can still prevent a task from starting.

`controller.submit(...)` returns a `MaybeCodeRun`, which is the request rather than
a single Run. The fragment assumes an opened `MaybeCodeController`, a prepared
Session input and an active host event consumer for approvals:

```ts
const run = await controller.submit({ input });
const result = await run.result; // 最终汇总结果
const runs = await run.runs(); // 本请求内每个真实 Run 的身份与结果
console.log(
  run.requestId,
  runs.map((item) => `${item.turn}:${item.runId}`),
);
```

Goal runs and steering runs are requests too, so delegation is available in every
Run the host starts, and the main Session never has two writers.

## Configuration

Role tool lists accept `read`, `glob`, `grep`, `shell`, `edit`, `write`, and `fetch`.
The default worker receives these coding tools; read-only tool sets contain
`read`, `glob`, and `grep`. A role's explicit tool list limits its available tools.
Children inherit the application's execution environment and fetch configuration.
Shell and search execute in the configured host or container environment; file
tools use the shared host workspace. `fetch` uses separate network approval and
address checks. MCP servers remain on the host. See
[execution configuration](../reference/configuration.md).

Merge `apps.maybecode.subagents` into the May configuration used by your host.
The `reviewer.model` below is a configured model profile name; replace it with
one present in your configuration. Its model must support the selected reasoning
effort. These are example limits; defaults are listed after the fragment.

```jsonc
{
  "apps": {
    "maybecode": {
      "subagents": {
        "guidance": "adaptive",
        "roles": {
          "worker": {
            "messaging": true,
            "instructions": "Inspect and change only the assigned files.",
            "tools": ["read", "shell", "edit", "write"],
            "delegateTo": ["worker"],
          },
          "reviewer": {
            "messaging": true,
            "model": "deepseek-v4-flash",
            "reasoningEffort": "high",
            "tools": ["read"],
            "delegateTo": [],
          },
        },
        "defaultRole": "worker",
        "limits": {
          "maxConcurrent": 2,
          "maxTasks": 24,
          "maxDepth": 3,
          "maxTaskTurns": 6,
          "maxDurationMs": 900000,
        },
        "runBudget": { "maxSteps": 24, "maxModelCalls": 24, "maxToolCalls": 48 },
        "maxModelCalls": 128,
        "maxTotalTokens": 200000,
        "reservationTokens": 32768,
        "reserveMainCalls": 2,
        "reserveMainTokens": 65536,
        "reserveMainDurationMs": 60000,
        "background": true,
      },
    },
  },
}
```

`"subagents": false` or `{"enabled": false}` turns delegation off; the tool then
never appears and no request is created. `worker` is registered by default, so
delegation works with no configuration. A role without `model` inherits the main
Session's model and reasoning effort; a role with `model` builds its own model and
`reasoningEffort`. Roles may only create the roles listed in their `delegateTo`.

The main request is depth 1, a delegated child is depth 2 and a grandchild is
depth 3; `maxDepth` refuses anything deeper, and `maxTasks` bounds the tasks of one
request including the main task.

Default graph limits are 2 concurrent tasks, 24 total tasks, depth 3, 6 turns per
task and 15 minutes per request. Task inputs are limited to 32,768 UTF-8 bytes
and outputs to 65,536 bytes. A child Run also has a five-minute default deadline.
`maxTotalTokens` is omitted by default; add it to enforce a request token allowance.

## Collect results in stages

For independent assignments or competing approaches, merge this example into
`apps.maybecode.subagents`. Leave closely dependent steps with one Agent.
The values illustrate the policy. A role can override `defaultBudget` with
its own `roles.<name>.budget`.

```json
{
  "maxModelCalls": 180,
  "reserveMainCalls": 12,
  "reserveMainDurationMs": 120000,
  "limits": { "maxDurationMs": 1800000, "maxConcurrent": 3 },
  "runBudget": { "maxSteps": 64, "maxModelCalls": 64, "maxToolCalls": 128, "maxDurationMs": 750000 },
  "defaultBudget": { "softModelCalls": 24, "finalizeMultiplier": 1.5, "warningThresholds": [0.5, 0.25, 0.1] },
  "scheduling": { "admission": "adaptive", "waitPolicy": "batch", "batchWindowMs": 5000, "strategy": "auto" }
}
```

1. Check `delegation_status`. Compare `shared` with `main`, `child` and
   `delegation`. These views account for different holds, including parent
   wake-ups and first calls. A missing call limit means there is no policy
   ceiling. Inspect `canCall`, active workers and remaining time as well.
2. Send distinct briefs and disjoint workspace-relative write paths. Use
   `files: []` for a read-only assignment. The `auto` strategy asks the model
   to keep dependent reasoning together. `independent` favors separate
   deliverables and `competing` compares different approaches against one
   acceptance test. Explicit strategies also check duplicate briefs with
   identical file scopes and overlapping write declarations in parallel work.
   Shell access still needs separate controls.
3. Check the receipt. The default `all-or-none` admits or rejects the whole
   batch. `adaptive` uses available slots, budget and observed role usage to
   size the batch. `strategy: "auto"` selects adaptive admission unless
   overridden. Only `taskIds` have been created. Review `deferred` and
   `rejected` before retrying any work. Dispatch checks available resources
   again, and unused holds are released when tasks stop.
4. Choose when to wake the parent. The default `all` waits for every result.
   `any` accepts the first terminal outcome. `first-success` waits for a
   complete success or all terminal outcomes. `batch` collects more results
   for up to `batchWindowMs` after the first outcome (1–60,000 ms, default
   5,000). A child can submit a partial result to finish its current stage.
5. Inspect the results with `check_delegated_task`. The main Agent can
   steer a running child with `steer_delegated_task`, send a message for a
   future turn with `send_message`, wait for selected children with
   `wait_for_delegated_tasks`, or cancel redundant work with
   `cancel_delegated_task`. Finishing the parent cancels remaining foreground
   work. Check existing effects before taking over.

During staged delivery, if the parent stops a child that is waiting for a model
response, the child allows that request to settle before stopping. This keeps
the shared usage record complete when the provider returns usage. The child
does not execute new tool calls from that response. Cancelling the whole
request or reaching the applicable deadline can still interrupt the call and
leave its usage unknown.

A soft budget or scheduling configuration enables staged delivery. The child
sees its soft limit at the start of a Run and reminders at the configured
fractions remaining (defaults 50%, 25% and 10%). At 24 calls in this example,
the host blocks new delegation and asks for delivery. At 36 calls (rounded
up after multiplying by the default 1.5), only text or `submit_result` remains.
Three consecutive identical single-tool reads, searches or failures with the
same result can trigger earlier delivery. Hard limits always apply.

Call `submit_result` alone with a 1–4,096 character `summary` and `partial: true`
(the default) to finish a stage. Use `partial: false` or a final text answer
for completed work. To request another stage in the same request, the parent
calls `continue_delegated_task` with `taskId` and `input`. The host verifies
the direct child, role, prior Session yield and remaining resources. The child
keeps its identity and Session, receives a new Run budget and must read existing
files again before editing. Unknown tool effects require reconciliation.
A hard stop alone cannot authorize continuation.

## Check progress and cancel background tasks

A child can call `report_progress` with a `summary` of up to 1,024 characters to
update its findings, checks and artifact paths. The main Agent can call
`delegation_status` for the latest reports, task states, changed files and
remaining request time, calls and tokens. When a child fails or is cancelled
with known effects, the main Agent can use the report in its wakeup data to
inspect the files and decide whether to take over. Verify reports independently.
The recent-request index saves progress at the end of the request. A process
interruption can leave the latest report out of the index.

`background` defaults to `false`. When enabled as in the example, the main Agent
can pass `background: true` to `delegate_tasks` to receive task IDs immediately
and continue independent work. Background tasks do not automatically wake the
main Agent. With just one concurrency slot, children stay queued while the main
task occupies that slot. Use default foreground delegation to wait for results.

The main Agent can call `check_delegated_task` to inspect a direct child's status
and result or `cancel_delegated_task` to request cancellation of a direct
background child and its descendants. Both tools accept `taskId`. Cancellation
follows the permission policy and leaves existing effects in place. If the state
is `cancelling`, wait for a terminal state before taking over files. After the
main Agent finishes, the request still waits for background tasks to finish or
require verification.

## Exchange evidence between siblings

The built-in `worker` enables messaging. Defining `roles` replaces the built-in
role list. For each custom role, including one named `worker`, set `messaging: true`
to opt in. Both tasks must have the same parent and both roles must opt in.
The host lists eligible task IDs and roles at dispatch. Workers can still
exchange messages at `maxDepth`. The parent receives final reports through
delegation. With staged delivery enabled, parents can also send messages to
their direct children even when the role disables sibling messaging.

For example, ask the parent to assign `producer` and `consumer` together. Have
`producer` send the observed API type to `consumer` with `send_message`. If
`consumer` still needs the type after its own investigation, have it call
`wait_for_messages`. Check both reports for evidence of the actual contract.

Messages are untrusted data. A send records a message without interrupting an
active Run or restarting a finished task. Waiting releases the slot and uses
another task turn. The host reserves capacity for one model call on wakeup
and refuses the wait if capacity is insufficient. When file scope checks are
enabled, the waiting task keeps its assignments. The next turn receives pending messages or an empty inbox
when no eligible sender can reply. Report any missing evidence and continue.
Avoid mutual waits and keep delegation and message waits in separate turns.
For strict dependencies, finish the prerequisite before assigning the next task.
See [task mailboxes](coordination.md).

## Prompt, briefs and file ownership

Every child brief must be standalone: goal, constraints, expected evidence and
report format. A child starts with its brief and has no access to the parent's
conversation history. The parent treats reports as data. The `files` list of a child declares
the workspace-relative files it may modify:

- the child may read any file in the workspace;
- `write` and `edit` refuse paths outside the declared `files`; an empty list
  allows no modifications, and omitting `files` leaves writes unrestricted;
- an existing file must be read by that child first, and a file whose content
  changed after the read is refused as a conflict;
- the `shell` tool has none of these limits, which is why briefs state file
  ownership explicitly.

File locks and version checks are shared by the main task and all children of one
workspace and cover this application's file tools. Changes made by a process
outside the application are detected on the next operation, not prevented.

## Budget

A child Run gets 24 steps, 24 model calls and 48 tool calls by default; a child
keeps the smaller value between its role `runBudget` and the
`apps.maybecode.subagents.runBudget`. The main Run defaults to 32 steps. Set
`apps.maybecode.maxSteps` to adjust it. The ACP command's `--max-steps` flag and
the programmatic `maxSteps` option override this setting. A `runBudget` can
lower the ceiling. One
request shares 128 model calls across the main Run, every child Run, the summary
calls made inside a Run and provider-native compaction calls. Every real
provider attempt reserves capacity before it is sent, so concurrent calls, extra
Steps and automatic provider retries all draw on the same ceiling. Each attempt
gets its own ledger entry: the retry wrapper announces the next attempt with a
`retrying` event, the budget records the failed attempt as unknown and reserves
the next attempt before it is sent. An attempt the ledger refuses is never sent,
so the request ends with the provider error that triggered the retry: that error
keeps the provider's name, message and code, the call identity of the failed
attempt and the reason the ledger blocked. Without an active request ledger the
retry policy of `apps.maybecode.retry` is unchanged.

The token ceiling is checked against a per-call reservation: insufficient capacity
fails before the request is sent. Calls that were already sent settle with their
real usage, so several concurrent calls can exceed the ceiling by the sum of their
overruns; a blocked ledger stops the request before the next model call. A provider
that reports no usage marks that call unknown and has the same effect, so usage can
never be skipped silently; the automatic retry of that same request is then refused
before it is sent, because the failed attempt is already unknown. After an unclean
exit, pending calls become unknown when the ledger is reopened. Goal and steering
Runs are requests too, so their calls are counted in the same ledger.

Native compaction that reports usage settles with it. A compactor that reports
nothing is charged its reservation and marked as an estimate, and the request
report then shows the token total as incomplete. Token totals combine provider
usage and estimates; they are not a ceiling on what a provider may charge.

Set `subagents.maxModelCalls` to `null` to omit the call-count ceiling.
Leave `reserveMainCalls` at zero in this mode. The journal still records up
to 10,000 physical attempts and refuses more when storage is full.

For a shared USD ceiling, provide `maxCostUsd`, `tokenPrices` and a positive
`reservationCostUsd` no greater than the ceiling. Set `reserveMainCostUsd` to
protect part of that amount for delivery. The ledger reserves each attempt
and settles its actual usage. A batch that cannot afford its holds reports
`DELEGATION_NO_COST`. Unknown charges block later calls under a cost limit.
Already dispatched work can exceed its reservation. Check `costComplete`
before using the reported cost. See [shared resources](coordination-resources.md).

Use these fields in `apps.maybecode.subagents` to leave capacity for the main
Agent to finish and verify its work. Each defaults to `0`. Positive values must
be below the corresponding request limit.

- `reserveMainCalls` and `reserveMainTokens` limit each child reservation,
  including concurrent calls and compaction. A positive token reserve requires
  `maxTotalTokens`. The example leaves two calls and two per-call token
  reservations for the main task. The main task can spend that capacity itself.
  A blocked ledger also blocks access to reserved capacity.
- `reserveMainDurationMs` subtracts the specified milliseconds from the remaining
  request time to set an additional child Run deadline. Positive values also
  leave 10% of the child Run limit, up to 10 seconds, for cleanup. After
  approval the built-in foreground shell shortens command timeouts to fit.
  No new shell command or model call starts during cleanup. A hard deadline
  can still interrupt active operations whose effects need verification.

When a child stops before a model call to protect delivery capacity, the
Session records `DELIVERY_RESERVE_CALLS`, `DELIVERY_RESERVE_TOKENS`,
`DELIVERY_RESERVE_COST` or `DELIVERY_RESERVE_DURATION` on `run.failed`.
For compatibility the durable task status remains `failed`.
`inspectSessionRunOutcome` and the task expose `limitedBy` for verified
resource stops. A limited child alone does not fail a delivered main task.
Unresolved effects still require verification. The [Terminal-Bench report](eval.md#run-maybecode-in-terminal-bench)
counts these stops as `limited`. A shell timeout alone does not determine
the Run outcome.

When any reserve is positive and no server-side tool interaction is pending,
the main Agent and children see the remaining request time, calls and any
configured token balance after the last tool result. Children also see their
remaining Run steps and time, with a prompt to report findings when capacity
runs low. Concurrent tasks can consume capacity at any time. The reminder is
a snapshot and stays out of Session history.

`DelegationTask.accounting` totals calls across turns and compaction per task,
including pending reservations. Incomplete usage sets `usageComplete` to `false`.
Only tasks with complete USD pricing for all calls include `costUsd`.

## Approvals, cancellation and recovery

Child tool requests use the same permission policy as the main Session, so a
denial stays a denial and no session grant is shared. Approvals are routed to the
task that raised them, and TUI, Web UI and headless callers answer through
`resolveApproval` as usual. A new user message, `cancel` and `close` stop the
request, its children and their descendants. Session and model changes require
the running request to finish or be cancelled first.

An explicitly cancelled request returns `RunCancelledError`. Interrupted model
usage stays unknown in the ledger and the request report keeps `usageComplete`
false.

When tool effects remain uncertain after tasks stop, `run.result` can reject with
`DelegationRecoveryError` from `@sortedyuan/coordination/delegation`. Use its
`requestId` and `taskIds` to locate records, inspect tool results and actual files,
then record verified findings. Avoid replaying those tasks even if the main Agent
already produced an answer. Recording findings preserves saved progress and usage.

A process that ends mid-request leaves a durable record. The next start reports
the request as interrupted, marks unfinished tasks as recovery-required, and never
replays a tool, a model call or a child Run. After checking external effects,
recovery findings can also close queued tasks and parents waiting for children
while the coordination runtime remains stopped:

```text
/delegations
/delegations tools <task-id>
/delegations resolve <task-id> <failed|cancelled> <verified finding>
```

Stale writer locks are never taken over automatically; use the coordination lock
recovery command with the exact lock contents after confirming the owner stopped.
The recent-request index contains up to 16 requests. Durable request journals and
budgets remain on disk after completion.

## Surfaces

Automatic request and task status notices are disabled by default. Use
`/delegations notifications on`, `off`, or `status` to change or inspect the
setting immediately, including during a run. The setting survives Session
switches in the current process. At startup, `apps.maybecode.delegationNotifications`
sets the initial value and defaults to `false`; it must be a boolean. Commands
do not write the configuration file. Enabling notices displays subsequent status
changes. Notices and `/delegations` display task status, parent IDs, files and Run
IDs. Each task shows cumulative model calls, tokens and the USD cost when available.
The label `usage incomplete` flags partial accounting. Older records without
cumulative usage retain their original token count. If a child has sent a report,
its task line shows the latest one under `Unverified child progress`, flattened
to one line. Check the reported files and verification results before using them.
Wrapped notice lines preserve colors and indentation, and selection copies the
original text without layout spaces or automatic line breaks.

- TUI and retained TUI print request and task status notices when enabled. Child
  tool output, approvals, and errors remain available independently of this setting.
- The Web UI adds a 子 Agent panel with the task tree, per-request usage and the
  commands above; `/delegations` also works in its console.
- Headless callers receive `delegation.started`, `delegation.updated`,
  `delegation.finished` and `delegation.event` events, plus
  `listDelegationRequests()`, `getDelegationState()`, `delegationToolRecords()`
  and `resolveDelegationRecovery()`.
- `/instructions` shows the same collaboration section that the model receives,
  including the currently authorized roles and limits while the delegation tool
  is available in this Run.

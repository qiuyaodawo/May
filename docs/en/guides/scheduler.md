# Schedule persistent time and event tasks

**English** | [简体中文](../../zh-CN/guides/scheduler.md)

Use `@sortedyuan/scheduler` to submit host tasks at a chosen time, on a cron schedule or
in response to an event. The scheduler stores trigger definitions and execution
records, and submits work through your `TaskDispatcher`. The public API is in
developer preview.

You need Node.js 22.16 or later, `@sortedyuan/scheduler`, local storage that supports
SQLite locking, and an idempotent host task service. The host configures Agents,
Sessions, execution, approvals and result delivery. Opening the scheduler leaves
timers stopped until you call `start()` or `tick()`.

## Daily brief

1. Implement a `TaskDispatcher` named `taskService`. Its `submit(request)` must
   durably accept work and return `{ taskId }`. Repeated `executionId` values
   return the same task without starting duplicate work.
2. In your Node.js service, open a dedicated database and create the job once.
   The following host fragment assumes `taskService` has been initialized and
   `daily-ai-brief` does not already exist:

```ts
import { Scheduler } from "@sortedyuan/scheduler";
import { SqliteSchedulerStore } from "@sortedyuan/scheduler/sqlite-store";

const scheduler = Scheduler.open({
  store: SqliteSchedulerStore.open("./data/scheduler.sqlite"),
  dispatcher: taskService,
  maxConcurrentSubmissions: 4,
  onError: (error) => console.error(error),
});

await scheduler.createJob({
  id: "daily-ai-brief",
  enabled: true,
  trigger: { type: "cron", expression: "0 8 * * *", timezone: "Asia/Shanghai" },
  task: {
    handler: "ai-brief",
    payload: { agent: "researcher", prompt: "Summarize AI developments with source links." },
  },
  misfire: { policy: "latest", graceMs: 7_200_000 },
});
await scheduler.start();
```

3. Keep the host process running. The job becomes due at 08:00 in
   `Asia/Shanghai`. Inspect `listExecutions({ jobId: "daily-ai-brief" })` for
   the accepted `taskId`; inspect your task service separately for the completed
   brief and delivery result.
4. During orderly shutdown, await `scheduler.close()` to settle submissions and
   release storage. Preserve the database for the next start. For an existing
   job, read or update it with its current revision instead of creating it again.

`taskService.submit(request)` must durably accept the task before returning
`{ taskId }`. Repeated calls with the same `executionId` must return the same
task identity without repeating Agent work. The host can enqueue work, launch an
Agent on its own worker, and publish the result separately. Compute a brief's
reporting window from `request.scheduledAt`, so a late start preserves its scope.

The scheduler persists `dispatching` before invoking the dispatcher. It saves
`submitted` and `taskId` after the host acknowledges acceptance. A crash between
these operations is recovered by submitting the same identity on the next
`tick()` or `start()`. A host receipt alone proves task acceptance; Agent success
and delivery success have their own host records.

For system cron, systemd timers, or Windows Task Scheduler, open the store, call
`tick()`, then close it. A service can instead call `start()` and keep the process
online. The two modes are mutually exclusive on one Scheduler. May does not
register a system service or start applications automatically.

## Rules and edits

`at` requires an ISO timestamp with `Z` or an explicit numeric UTC offset. `cron`
requires five fields and an IANA timezone. `cron-parser` handles expression
parsing; randomized `H` fields and predefined aliases are rejected. A nonexistent
local time during a daylight-saving transition is skipped. A repeated local
minute triggers once, at its first occurrence. `event` subscribes to an exact
topic. The host validates webhooks and publishers before calling `publish()`.

Job IDs, handlers, event sources, event IDs and topics contain 1–256 characters
without control characters. Topics also contain non-whitespace text. Event
timestamps contain a date and time as well as an explicit UTC offset.

Create and update validate inputs immediately. Jobs have monotonic `revision`
values. `updateJob(id, changes, expectedRevision)` and
`deleteJob(id, expectedRevision)` reject stale revisions. Each execution retains
its accepted job snapshot. Pausing or deleting a job does not cancel already
accepted work. Re-enabling a job computes time occurrences from the enabling
time. Deleted IDs remain reserved, protecting old identities and deduplication.

`task.payload` and event payloads are finite JSON values. Timestamps are strings;
sequence cursors and revisions are safe integers. Task and event payloads are
limited to 64 KiB and 60 levels of nesting. Each stored JSON value is limited to
1 MiB and 64 levels of nesting. Credentials belong in host services; persist
configuration references in payloads.

## Late starts

`graceMs` is the allowed delay for a due occurrence. An occurrence processed
within that window is eligible under both policies. If the earliest due time is
older than that window:

- `skip` records the missed interval without submitting it;
- `latest` selects only the most recent due time, submits it when it is within
  the window, and records older missed occurrences as skipped.

For the example, a restart at 09:00 submits the 08:00 task; a restart at 11:00
skips it. Years of missed cron times are summarized in bounded skipped records,
with the skipped interval described in `detail`, rather than creating every old
task. One-shot times can be created in the past and follow the same rules.

## Events

After authenticating the event publisher, create an enabled job matching its
topic. This fragment uses the open `scheduler` from the service above and
requires the host dispatcher to implement `issue-review`:

```ts
await scheduler.createJob({
  id: "review-new-issues",
  enabled: true,
  trigger: { type: "event", topic: "issue.opened" },
  task: { handler: "issue-review", payload: { agent: "reviewer" } },
  misfire: { policy: "skip", graceMs: 0 },
});
const records = await scheduler.publish({
  source: "github",
  id: "delivery-123",
  topic: "issue.opened",
  occurredAt: "2026-10-04T10:00:00+08:00",
  payload: { repository: "example/project", issue: 123 },
});
```

Inspect returned records for submission state and `taskId`. The event trigger
uses the exact topic; its required `misfire` field applies to time triggers and
does not delay event acceptance.

An event and all matching job execution snapshots are accepted in one
transaction. A repeated `source` and `id` returns the original matches. Different
content with the same identity fails. Object key order does not change JSON
identity. Jobs added or edited after acceptance do not receive that old event.
`publish()` submits the accepted records and returns their current states.
Opening is sufficient for explicit event publishing; timers remain opt-in.

## Lifecycle and failures

`start()` requires an `onError` callback and starts an internal wakeup loop.
Background failure stops the loop and reports the error. `tick()` failures
reject its Promise. An exception from the background `onError` callback is
re-thrown as an uncaught error. `TaskRejectedError` records `failed` only when the host can
prove that it did not accept the task. Other submission failures preserve
`dispatching`; retrying a tick preserves identity. Storage failures stop further
work and require reopening the Scheduler.

`stop()` immediately prevents new event acceptance and waits for admitted
operations and submissions to settle. A later `tick()` or `start()` explicitly
reactivates acceptance. `close()` stops, drains, and releases storage; repeated
close calls are safe. Dispatchers must settle their Promises: the scheduler
does not infer acceptance from a timeout and does not cancel host Agent work.

`maxConcurrentSubmissions` bounds dispatcher calls, not Agent execution. The
default is 4. The host manages Agent concurrency, Run budgets and Session serialization.
`listExecutions({ jobId?, status?, afterSeq?, limit? })` returns stable ascending
sequence pages, with a default limit of 100 and a maximum of 1,000.

## Storage and deployment

`SchedulerStore` exposes synchronous `get`, `list`, `put`, `delete`, `transaction`
and `close`. Transactions must commit or abort together and must not return a
Promise. The store has exclusive ownership for the open Scheduler's lifetime.

The SQLite adapter uses `node:sqlite`, schema identity/version checks, WAL and
FULL synchronization. A companion `<database-path>.lock` file holds the OS lock
for host ownership. The operating system releases it when the process ends, and
another active host fails immediately. Use a local filesystem with working file
locks. Keep the lock files while the host runs. Stop all scheduler hosts that
share the database and upgrade them together. The SQLite records retain their format.
The store contains plaintext task and event data. Use host access controls and
retain backups. Execution, event deduplication and deleted-ID records are retained;
storage retention and archival are host operational responsibilities.

The package uses Core's telemetry API, `cron-parser` and `luxon`. Core, Session
and Application can operate independently of the scheduler.

## Execution diagnostics

`Scheduler.open({ store, dispatcher, tracer, telemetry })` accepts an optional
Core `Tracer` and a validated `TelemetryCorrelation` with `version: 1`.
Enabling either option adds `request.telemetry.schedulerExecutionId` to each
task submission. A tracer also creates `may.scheduler.submit` and propagates
its parent context. The span measures task acceptance; task execution has its
own child spans in the host. Pass the envelope into `CoordinationRuntime` or
an Agent adapter to associate task, Session, Run and provider attempts.

Each repeated submission creates a new diagnostic span. The host must compare
task identity using the execution ID and business fields, excluding the
`telemetry` envelope from its deduplication fingerprint. Correlation metadata
does not change the accepted task, its payload, or its execution identity.
The scheduler does not persist trace spans. Retention belongs to the telemetry
component. See [model and telemetry integration](model-telemetry-integration.md).

## Verification

```powershell
pnpm --filter @sortedyuan/scheduler test
pnpm --filter @sortedyuan/scheduler test:live
pnpm test:package:scheduler
pnpm test:integration:scheduler
pnpm docs:check
```

Tests use real SQLite, real host task receipts, actual artifact handlers and child
process interruption. `test:live` records an exact start timestamp and schedules
one task at that timestamp plus 60,000 ms. It reports planned and observed times,
delay, execution identity, task identity and the resulting artifact. Output lives
under the ignored `.test-output/scheduler/` directory. This offline task-host
check validates scheduling and acceptance independently of model or news access.

`test:integration:scheduler` uses the host's configured default model and makes
one real May Agent call. It schedules a task exactly 60,000 ms after its recorded
start, collects public GitHub release data from `vllm-project/vllm` and
`huggingface/transformers` for the preceding 24 hours, and writes `brief.md`,
`notification.json` and `report.json`. An empty source window is reported
explicitly. This bounded source selection verifies the scheduling-to-Agent path;
a production news handler supplies its own broader source coverage and delivery.
The notification artifact is stored locally. This command requires network access
and a valid model configuration and uses the configured provider's quota.

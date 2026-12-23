# Package reference

**English** | [简体中文](../../zh-CN/reference/packages.md)

Use this reference to locate a package, its public import paths and the guide for
configuring it. Reusable framework code lives in `packages/`; executable products
live in `apps/`. Applications depend on packages, and packages keep their imports
within the reusable layer.

Each package declares its current version in `package.json`. The repository requires
Node.js `>=22.16.0` and pnpm `12.4.2`. Read
[Compatibility and stability](compatibility.md) for public API and persistence
format stability. An import path listed here is a package export; installation
and release scope are governed by the repository's release configuration.

`@sortedyuan/may` contains the framework modules listed below; install the package
once and import the required subpaths. Providers, Gateway, integrations and UI
retain their own packages. The release list contains 19 packages.

## Choose a package for your task

| Goal                                        | Start with                                            | Usually add                                                                 |
| ------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------- |
| Run a model/tool loop in memory             | `@sortedyuan/may/core`                                | A provider adapter                                                          |
| Define reusable Agent behavior and policy   | `defineAgent()` from `@sortedyuan/may`                | `ToolRegistry` from `@sortedyuan/may/core`                                  |
| Build a durable single-session Agent        | `AgentDefinition.open()` or `AgentApplication.open()` | `@sortedyuan/may/session`, `@sortedyuan/may/context`, permissions and tools |
| Manage several Sessions                     | `AgentWorkspace` from `@sortedyuan/may`               | `SessionCatalog` from `@sortedyuan/may/session`                             |
| Coordinate teams and remote workers         | `@sortedyuan/coordination`                            | Agent definitions, durable stores and host policies                         |
| Continue work toward a durable goal         | `@sortedyuan/goals`                                   | A host Agent and bounded continuation policy                                |
| Trigger tasks on a schedule or event        | `@sortedyuan/scheduler`                               | SQLite storage and an idempotent dispatcher                                 |
| Evaluate task results across configurations | `@sortedyuan/eval`                                    | Execution adapters, isolated environments, evaluators and reports           |
| Extend an application with lifecycle Hooks  | `@sortedyuan/may/plugin`                              | `@sortedyuan/may/services` and reusable plugins                             |
| Build a terminal Agent                      | An application controller                             | `@sortedyuan/tui` and its `keybindings` subpath                             |
| Build a browser Agent                       | `UiHost` or `ApplicationUiHost`                       | `@sortedyuan/ui-client` and `@sortedyuan/web-ui`                            |
| Build a coding Agent                        | An application controller                             | `@sortedyuan/coding-tools` and an execution isolation policy                |
| Select models from configuration            | `@sortedyuan/config`                                  | `@sortedyuan/providers`                                                     |
| Read durable history through a tool         | `@sortedyuan/may/session/tools`                       | An active `Session` or `AgentApplication`                                   |
| Validate and store image replies            | `@sortedyuan/media`                                   | A host `MediaReader` for URL or file sources                                |
| Trace execution and inspect diagnostics     | Core's `Tracer` interface                             | `@sortedyuan/observability`                                                 |
| Consume or expose MCP capabilities          | `@sortedyuan/mcp`                                     | Permissions and reviewed host services                                      |

For a complete application lifecycle with Sessions, approvals, Context management
and shutdown, start with [Building an Agent](../guides/building-an-agent.md).

## Runtime and application

### `@sortedyuan/may/storage`

Independent local file coordination exports `withFileAccess`, `acquireFileLock`,
`acquireFileLockSync`, `writeFileDurable`, `replaceJournalFile`, `syncDirectory` and
`hasErrorCode`. Session, configuration, media, MCP credentials and delivery reuse this module.
See [Coordinate local file access](../guides/custom-storage.md#coordinate-local-file-access).

### `@sortedyuan/may/core`

The provider-neutral execution kernel exports `May`, `Model`, `Tool`, `Context`,
`ToolExecutor`, `ToolScheduler` and `InMemoryContext`. It runs model/tool Steps,
streams events, schedules tools and propagates cancellation. It also exports
`AsyncStateSerializer`, which runs asynchronous state changes one at a time, and
`omitUndefined()`, which copies an object without its `undefined` fields and types
those fields as optional. Storage, provider
selection, application configuration, permission policy and UI belong to the
host application.

`MayError` exposes a typed `code` and supports an optional `cause`.
Catch `ProviderError` from `@sortedyuan/providers` or `LspError` from
`@sortedyuan/lsp-tools` to handle errors in that domain. Catch a concrete
subclass when the caller needs recovery behavior specific to that error.

`ToolRegistry` implements `Iterable<Tool>`. Its API includes `register()`, atomic
`registerAll()`, `has()`, `get()`, `require()`, `size`, `names()`, `values()`,
`definitions()`, `clone()`, iteration and static `compose()`. Ambiguous names
throw `DuplicateToolNameError`. A registry keeps the original Tool identity and
checks registered descriptor values and references for later replacement;
registration keeps schema references without deep freezing them.

`May` snapshots iterable membership at construction. Each Run uses
`ToolRegistry.snapshot()` to freeze copied descriptors and schemas and capture
callbacks. An optional additive `toolSource` is resolved once for each
Run/continue; authorization binds the tool definition and host version.
`@sortedyuan/may/plugin/built-ins` exports `createToolLoopGuardPlugin`,
`createToolInputRepairPlugin`, and `createSecretObfuscatorPlugin` for loop detection,
schema-guided input repair, and outbound secret obfuscation. See
[Custom tools](../guides/custom-tool.md) and the
[Core README](../../../packages/may/docs/core/README.md).

### `@sortedyuan/may` and `@sortedyuan/may/application`

Headless orchestration above Core exports:

- `AgentDefinition` and `defineAgent()` for reusable behavior and policy;
- `AgentApplication` for one active durable Session;
- `AgentWorkspace` for active Session selection and Catalog updates;
- `AgentController` and `AgentWorkspaceController` for UI-independent control.

Definitions snapshot tool iterable membership. Each `open({ store, ... })`
creates an independent application/Session lifecycle with host-supplied storage,
identity and metadata. Captured Models, Context factories, executors and
schedulers remain caller-owned; opening applications reuses these collaborators.
Session persists Context inspection and compaction results. Applications can
install `session_history` and tool presentation support.

`AgentWorkspace` and `AgentWorkspace.open` use the generic parameter order
`<Event, Extension, Compaction, Run, Application>`.
`@sortedyuan/git-workspace` exports `ProjectGitWorkspace` and its checkpoint,
diff, restore and worktree types for host-controlled Git workflows, along with
`openShadowGitSnapshotStore` for lock-free out-of-repo shadow Git snapshots and two-stage
reversible revert (`stageRevert`, `clearRevert`, `commitRevert`).
See [Agent and Application](../concepts/agent-application.md) and the
[Application README](../../../packages/may/docs/application/README.md).

### `@sortedyuan/coordination`

`CoordinationRuntime` executes a host-defined DAG under one coordinator.
`pipeline()` and `parallelTasks()` produce the same graph structure.
`createApplicationAgent()` opens an independent Session for each task controller,
routes approvals and supports per-Run budgets and evidence-based recovery.
`onOpen` binds Session-owned helpers before the first input.

`createAttachedApplicationAgent()` binds a host-owned application to a task. The
host supplies Session ownership and per-turn submit options; the adapter maintains
input identity, safe yield and cancellation, rejects a second concurrent claim
and leaves opening and closing the application to the host.
`CreateCoordinationOptions.sessionIds` binds root tasks to existing Sessions.
`TaskSpec.files` declares workspace-relative files a task may modify.

Optional capabilities are explicitly authorized by the host:

- `delegate_tasks`: nested tasks, safe yield and identified wakeup turns, bounded
  by task count, depth and turn limits;
- `send_message` / `wait_for_messages`: bounded durable peer messages and per-turn
  inboxes;
- `handoff_task`: transfer of a logical task to a new Agent Session with an
  explicit context summary and durable controller history;
- `retryTask()`: a host-only new Attempt;
- `rewriteGraph()`: a host-only atomic change to future, never-submitted nodes.

Delegation, messaging and handoff policies default to denial. Recovery reconciles
unknown effects before scheduling more work. `resolveRecovery()` also accepts
queued and waiting tasks before the runtime starts, when no execution is active.

| Import path                           | Purpose                                                                                        |
| ------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `@sortedyuan/coordination`            | Runtime, graph builders, Agent adapters, policies and resource interfaces                      |
| `@sortedyuan/coordination/file-store` | `FileCoordinationStore` local single-writer coordination journal                               |
| `@sortedyuan/coordination/remote`     | Remote leaf Worker, durable receipts and authenticated transport                               |
| `@sortedyuan/coordination/plugin`     | `createCoordinationPlugin` for task graph creation, restoration and release                    |
| `@sortedyuan/coordination/delegation` | `createDelegationPlugin` and `createWorkspaceFilesPlugin` for child Agents and workspace files |

The `delegation` entry also exposes the `host`, `budget`, `files`, `configuration`,
`instructions` and `types` subpaths. Only the `delegation` entries import
`@sortedyuan/coding-tools` and `@sortedyuan/mcp`; both are install dependencies of
`@sortedyuan/coordination`. See [reusable plugin packages](../guides/plugins.md#reusable-plugin-packages).

The main `@sortedyuan/coordination` entry exports `FileSharedBudget` for shared usage
reservations and `FileArtifactStore` for
immutable, scoped text artifacts. `TaskWorkspaceManager` manages isolated file
copies and `WorktreeTaskWorkspaceManager` manages isolated Git worktrees with branch
rescue on merge conflicts; applying their changes requires a host action. It also exports
`createStreamConcurrencyLimiter` / `createStreamConcurrencyModel` for deadlock-free
per-stream concurrency limiting and `createDelegatedTaskTools` for optional background
delegation status and mid-flight steering. These resources use local
ownership and journaling. Remote Workers retain their own receipts while one
coordinator owns scheduling; high-availability or multiple-writer failover is
outside the current transport.

See [Task graphs](../guides/coordination.md),
[Shared resources](../guides/coordination-resources.md),
[Attempts and graph revisions](../guides/coordination-lifecycle.md),
[Remote Workers](../guides/coordination-remote.md) and
[MaybeCode teams](../guides/maybecode-team.md).

### `@sortedyuan/goals`

Durable goal state, bounded continuation and model-facing goal tools compose
through public Agent, Model and Context interfaces. The host supplies execution
and continuation policy. See [Goals](../guides/goals.md).

### `@sortedyuan/scheduler`

Durable scheduling supports one-shot times, five-field timezone-aware cron,
host-published events, atomic event deduplication and restart-safe submission.
Hosts call `start()` or `tick()` and own Agent execution, permissions, concurrency
and result delivery. `@sortedyuan/scheduler/sqlite-store` exports exclusive SQLite
storage. See [Scheduling](../guides/scheduler.md) for dispatcher idempotency,
misfire policies and recovery.

### `@sortedyuan/eval`

`EvalRunner` validates and expands versioned Cases and Variants into Trials,
executes them in isolated environments, runs independent evaluators and produces
durable Reports. Runtime outcome and task verdict are separate report fields.

| Import path                     | Purpose                                                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------------------- |
| `@sortedyuan/eval`              | Types, registry, validation, runner, environments, evaluators, reports, commands and telemetry |
| `@sortedyuan/eval/application`  | `createApplicationExecutionAdapter()` for fresh application Sessions                           |
| `@sortedyuan/eval/coordination` | `createCoordinationExecutionAdapter()` and `EvalTrialBudget` for fresh task graphs             |
| `@sortedyuan/eval/file-store`   | `FileEvalStore` for exclusive local experiment storage                                         |

Adapters require a version, fresh execution resources and bound trial budgets.
Suite modules and command evaluators execute trusted host code. Cancellation and
restart preserve unknown-effect evidence for host reconciliation. See
[Evaluate Agent task results](../guides/eval.md).

### `@sortedyuan/may/plugin`

Scoped plugin hosting provides typed versioned services, dependency validation,
configuration schemas, state migration, ordered lifecycle Hooks, resource cleanup
and serialized composition changes. Application integrates plugins with Agent
definitions, runtime factories and durable Sessions. See
[Plugins, services and lifecycle Hooks](../guides/plugins.md).

### `@sortedyuan/may/services` and reusable plugins

Shared service tokens and ordered registries describe tool, instruction, Model
and Context contributions. Application reexports tokens through
`applicationServices` and composes direct options through plugin factories.

The [plugin catalog](../guides/plugins.md#reusable-plugin-packages) lists factories
in May, Coordination, MCP, Observability and Gateway. Telegram and Feishu channels
belong to MaybeClaw. `@sortedyuan/gateway/rpc` and
`@sortedyuan/gateway/examples/rpc-file-agent` provide the RPC adapter and its example.
Product combinations live in each application's `src/plugins/`.
`pnpm test:package:plugin` verifies independently installed tarballs and their
runtime dependency chains.

### `@sortedyuan/gateway`

Gateway extensions provide Agent adapters through `/adapters`, RPC through `/rpc`,
durable delivery through `/delivery`, and HTTP service hosting through `/web-api`.
The host supplies authentication, product routes, channel implementations and
application policy. See [MaybeClaw](../guides/maybeclaw.md) for a complete host.

### `@sortedyuan/may/skills`

Agent Skills discovery, parsing, bounded resource loading and Session activation.
Application integrates skills with durable state and dynamic Context instructions.
See [Agent Skills](../guides/skills.md).

### `@sortedyuan/observability`

Tracing and diagnostics implement Core's optional `Tracer` interface. Exports
include `BasicTracer`, deterministic sampling, immutable completed spans,
in-memory and serialized/bounded processors, and memory, JSON console and local
JSONL exporters. `OpenTelemetryTracer`, `OpenTelemetryMetricRecorder` and
`createOtlpTelemetry()` integrate external telemetry. `DiagnosticsStore` and
`TaskAssessment` support application diagnostics and task assessment.

Core, Application, Session, Model and tool contexts explicitly propagate trace
identity. The host owns processor lifetime and cleanup. See
[Observability and tracing](../guides/observability.md).

### `@sortedyuan/mcp`

The client pool connects to configured stdio or Streamable HTTP endpoints,
negotiates MCP and adapts discovered tools to Core `Tool`. Model-visible names
include namespaces and collision checks. Calls propagate cancellation, progress
and optional injected tracing. The opening application must close the pool and
the processes it owns. Server status, lifecycle events and bounded sanitized
stderr support diagnostics.

`catalog()` returns versioned metadata. `refresh()` and `reconnect()` update the
pool; `toolSource: () => pool.tools` binds an immutable tool set for each Run.
Host-driven resources/templates, prompts, completion and watches use bounded
content and explicit attachments. Additional exports include:

- `McpInteractionBroker` for opt-in bounded form/URL interaction, owned modern
  MRTR continuations, cancellation and expiry;
- `McpHostServices` and endpoint `host` switches for reviewed Roots/Sampling;
  `createMcpModelSampler()` makes isolated, bounded provider calls with tool
  execution disabled and without access to Session Context;
- `McpTaskJournal`, `parseMcpTask`, `mcpTaskToUserMessage` and pool task APIs for
  opt-in modern Tasks, durable ownership and explicit result attachments;
- `pool.openApp`, `mcpAppSandboxResponse` and `@sortedyuan/mcp/apps-browser` for browser
  Apps with consent, origin and CSP restrictions;
- `@sortedyuan/mcp/server` for `createMayMcpServer()` and authenticated, authorized
  tool/resource/prompt exports with an explicit public-result projection.

Native OAuth and an OS-keyring-backed encrypted credential vault are optional.
Legacy interactive operations require an explicit single-operation process or
Session. The server export requires the host to start its listener and choose
exported capabilities. See [MCP tools](../guides/mcp.md),
[Authentication](../guides/mcp-auth.md), [Tasks](../guides/mcp-tasks.md),
[Apps](../guides/mcp-apps.md) and [Server authoring](../guides/mcp-server.md).

## State and policy

### `@sortedyuan/may/context`

Replaceable Context factories and compaction strategies include managed in-memory
Context, inspection, automatic compaction, summary-tail, history-reference, pruning,
`createIncrementalInstructionTracker` (epoch-based stable-prefix instruction deltas),
`EmergencyOverflowShrinkStrategy` (multi-stage overflow fallback), and
`ShakeCompactionStrategy` (zero-LLM mechanical offload).
`@sortedyuan/may/context` also provides model-backed summarization, and
`@sortedyuan/may/context/checkpoint` exports `createContextCheckpointTools` /
`createContextCheckpointPlugin` for model-controlled exploratory checkpoint and rewind.
Context contains the current model-visible view; Session retains durable history.
See [Context and history](../concepts/context-and-history.md).

### `@sortedyuan/may/session`

Durable conversation identity and facts include serialized submission and
continuation, event history, cursor-based queries, in-memory storage and branching
through `Session.fork()`. `@sortedyuan/may/session/file-store` supplies JSONL storage;
`@sortedyuan/may/session` supplies in-memory and file Catalogs. A Catalog discovers
Sessions; a Session Store reads and appends one Session's records.
See [Configure Session storage](../guides/custom-storage.md) and
[Session, Run and Step](../concepts/session-run-step.md).

### `@sortedyuan/may/permissions`

A headless `ToolExecutor` evaluates `PermissionPolicy`, publishes approval
requests and accepts allow/deny decisions, including optional denial `feedback`
forwarded to the model and recorded in Session history. Session grants last within the
configured executor lifetime. `createDeclarativePermissionPolicy` evaluates ordered
glob/prefix rules and `createPlanModePermissionPolicy` enforces read-only Plan Mode
restricted to configured plan files. `PermissionRuleStore`, `PersistentPermissionRule`
and `InMemoryPermissionRuleStore` support persistent approval rules;
`@sortedyuan/may/permissions/file-store` exports `FilePermissionRuleStore`.
The host provides approval UI and any required execution isolation. See
[Permission policy](../guides/permission-policy.md) for scope, expiry and revocation.

### `@sortedyuan/config`

Loads and validates provider connections, model profiles and application-owned
configuration. `@sortedyuan/config/schema` exports JSON Schema. The runtime `apps` value
is generic; the bundled editor schema additionally describes MaybeCode settings.
Third-party applications validate their own application section. See
[Configuration reference](configuration.md).

## Models and providers

### `@sortedyuan/providers`

`ProviderAdapterRegistry` provides instance-owned built-in adapter registration,
configured model selection and capability resolution. Protocol implementations
are also independently consumable:

| Import path                               | Protocol                                       |
| ----------------------------------------- | ---------------------------------------------- |
| `@sortedyuan/providers/openai`            | OpenAI Responses API and native compaction     |
| `@sortedyuan/providers/openai-compatible` | Shared Chat Completions-compatible helpers     |
| `@sortedyuan/providers/anthropic`         | Anthropic Messages API                         |
| `@sortedyuan/providers/deepseek`          | DeepSeek Chat, Responses, Messages             |
| `@sortedyuan/providers/zhipu`             | Zhipu GLM Chat                                 |
| `@sortedyuan/providers/kimi`              | Kimi Chat                                      |
| `@sortedyuan/providers/gemini`            | Native Google Gemini streaming GenerateContent |

`google-gemini` uses `GeminiModel` from `@sortedyuan/providers/gemini`. It supports
system instructions, media inputs, tool calls/results and structured output.
Ordered native response parts, including `thoughtSignature`, are persisted in
assistant `modelState` for continuation. Input usage includes cached tokens;
output usage includes reasoning tokens. Missing detail fields stay absent.
JSON/schema responses are validated and incompatible server output fails with
the response usage receipt. See the [package reference](../../../packages/providers/docs/gemini/README.md)
for options, source forms, errors and real service checks.

`@sortedyuan/providers/openai-compatible/http` exports `readSseData` and
`parseRetryAfterMs`. SSE decoding uses `eventsource-parser`, supports LF, CRLF and
CR, and accepts a final event without a blank line at EOF. Aborting or ending
iteration early releases the response body. Retry-After supports seconds,
including decimals, and HTTP dates; the result is milliseconds or `undefined`
when missing or unrecognized.

A Chat Completions chunk with a top-level `error` immediately fails the stream.
Readable server `message`, `type` and `code` fields remain in the visible error;
unreadable error shapes receive an explicit diagnostic. Failed streams omit
`response.completed` and remain failed after `[DONE]` or `finish_reason`.
The root entry also exports `BUILTIN_MODEL_CATALOG` / `lookupModelCatalogEntry` /
`resolveModelPricing` (offline context-limit and USD pricing metadata),
`compileCachePolicy` (multi-breakpoint cache policy compilation), and
`FallbackModel` / `withModelFallback` (ordered model failover with primary cooldown).
`RetryingModel` adds a dedicated network-outage retry budget and wraps native context
compaction, and OpenAI-compatible adapters allow omitting `Authorization` for local
loopback endpoints.
See [Custom Models](../guides/custom-model.md) and
[Provider compatibility](compatibility.md).

## Tools and media

### `@sortedyuan/coding-tools`

Workspace-bound read, edit, write and shell tools support coding applications.
`read` supports streaming windowed reads for files above `maxBytes`, optional line
numbers and content hash anchors, directory listings, image metadata, and fuzzy path
suggestions; `edit` supports three-level progressive matching, LCS line-ending
preservation, multi-edit batches, and line-voting `missHint` diagnostics. Additional
exports include `createDeleteTool`, `createMoveTool`, `createApplyPatchTool`,
`createQuestionTool`, `createTodoTool`, `scanShellCommand` (zero-dependency
Bash/PowerShell static command and destructive-Git scanning), and `minimizeShellOutput`
(command noise reduction alongside grapheme-safe head/tail truncation and disk offload).
Read, edit and write accept a host-owned path-lock `guard` for concurrent
executors. `@sortedyuan/coding-tools/instructions` exports instruction loading
(including `loadSubdirectoryInstructions` for lazy ancestor discovery) and
`@sortedyuan/coding-tools/change-preview` exports coding change previews.

`codingRuntimeInstructions()` generates workspace, operating system, shell, Agent
role, Session origin and permission fields. `shellRuntimeInstructions()` provides
shell-specific syntax guidance. Project instructions include their absolute
source path. See [MaybeCode instruction composition](../guides/maybecode-instructions.md).

In host mode, shell commands run with the host process's permissions. PowerShell returns
`exitCode: 0` when the final command succeeds. A failed final command preserves the
latest nonzero native exit status, or returns `1` when unavailable. `exit N`
returns `N`. Earlier non-terminating errors remain in `stderr` when a later command
succeeds. See [Custom tools](../guides/custom-tool.md) for permission and isolation
requirements.

When a foreground `shell` command times out, `CODING_TOOL_COMMAND_TIMEOUT`
includes an excerpt of available output and the raw output directory if saved.
For background commands, `createShellJobTool({ cwd, execution })` creates a
noninteractive `shell_job` tool. Pass an open `CodingExecutionEnvironment`.
MaybeCode registers this tool for the main Agent with the default writable
workspace tools and permission policy. In default mode, starting a command
requires approval. Polling and stopping that Run's jobs need no further approval.

- `start` takes `command` and optional `timeoutMs` (default 120000, maximum 600000).
  It returns a `jobId` without waiting for exit. Keep the command in
  the foreground of its shell so the execution environment can track it.
- `poll` takes `jobId` and optional `waitMs` (0–60000, default 0). It waits for
  exit up to that limit. It returns new `stdout` and `stderr`, cumulative byte
  counts, `elapsedMs`, status and exit details. Each stream retains the latest
  65536 unread bytes by default. Check `stdoutTruncated` and `stderrTruncated`
  for dropped data. On Linux hosts with compatible `ps`, a live poll can also
  report `residentBytes` and `cpuSeconds` summed over live session members.
- `stop` takes `jobId`, requests process-tree termination and waits for the
  result. Aborting the start signal or reaching the job timeout also stops
  the job. Aborting a poll only interrupts that wait. If the status is
  `unconfirmed`, check for surviving processes before retrying.

Each tool tracks up to four active jobs and 16 records in memory. New starts
can evict old completed records. Jobs belong to one Run and cannot resume
from Session history. Hosts must await `closeRun(runId)` when the Run ends,
yields or fails, then await `close()` before closing the execution environment.
Cleanup rejects with `CODING_EXECUTION_TERMINATION_FAILED` if termination
could not be confirmed. MaybeCode handles these lifecycle calls.

### `@sortedyuan/lsp-tools`

`openLanguageServerManager` manages stdio servers for explicitly enabled
TypeScript/JavaScript, Python, Rust, Go, and custom language definitions.
`createLspTools` provides ten read-only queries (diagnostics, definition, references,
hover, document symbols, workspace symbols, implementation, code actions, call
hierarchy, and formatting preview) and `lsp_rename`.
`createRenamePreview` prepares approval data. References and rename include textual
completeness cross-check warnings, and managers support optional deferred diagnostics
with staleness tracking and deduplication (`takeDeferredDiagnostics`). Managers own
process shutdown, document synchronization, diagnostics, and durable rename recovery;
close them before their execution environment. See the [package README](../../../packages/tools/lsp/README.md).

Coding hosts can pass `manager.fileFeedback` to coding-tools edit/write options.
Those tools return optional `diagnostics` after writing. `WorkspaceFileGuard.runMany`
protects multi-file changes; `atomicWriteText` and `createTextChangePreview` are
public helpers. Execution environments expose `cachePath`, `toEnvironmentPath`,
`toHostPath`, and `spawn` with `stdin: "pipe"`; opening accepts `cacheDirectory`.

For host web search, coding-tools exports `createWebSearchTool`,
`createDeepSeekSearchBackend`, and `createZhipuSearchBackend`. These are separate
from the seven default coding tools. Providers exports `createKimiFormulaTools`
from its root and `/kimi`, using original `ToolCall.rawInput` for Formula calls.
See [search and LSP configuration](configuration.md#maybecode-search-and-language-servers).

### `@sortedyuan/may/session/tools`

The bounded, read-only `session_history` tool queries durable Session history.
`AgentApplication` can install it automatically; lower-level hosts can construct
it directly.

### `@sortedyuan/media`

`imageAttachment()` derives attachment metadata. `displayParts()` projects text
and images and omits reasoning content. `inspectImage()` validates PNG, JPEG,
WebP, GIF and AVIF within 32 MiB and 40 million input pixels. `readEmbeddedImage`
validates base64 content and MIME agreement; URL and file-ID bytes require a
host-provided `MediaReader`.

`FileMediaStore` validates and saves images, verifies saved files and defaults to
`readEmbeddedImage`. `imagePng()` converts a validated image to PNG. See
[Image replies](../guides/images.md) for terminal, Web UI and channel integration.

## UI

### `@sortedyuan/tui`

Terminal primitives and Agent-aware projections use these import paths:

| Export                           | Purpose                                                         |
| -------------------------------- | --------------------------------------------------------------- |
| `@sortedyuan/tui`                | Components, renderer, editor, focus, scroll and terminal driver |
| `@sortedyuan/tui/node-terminal`  | Line-oriented Node terminal adapter                             |
| `@sortedyuan/tui/transcript`     | Session/live-event transcript store and retained view           |
| `@sortedyuan/tui/tool-renderers` | Instance-owned tool presentation renderers                      |
| `@sortedyuan/tui/slash-commands` | Command parsing and completion state                            |
| `@sortedyuan/tui/list-selection` | Filtered list and picker state                                  |

`createNodeTerminal()` from `@sortedyuan/tui/node-terminal` returns a `TerminalIO`.
Call `question(prompt, { password: true, signal })` to read hidden input. Both input
and output must be TTYs. Password questions isolate and restore input history,
never display entered characters, and reject `suggestions`. The returned string
is the entered value. Abort through `signal`; await `close()` when finished.
The Node adapter waits for active suggestion providers and propagates their
failures through `close()`. Custom `TerminalIO.close()` implementations may
return `void` or `Promise<void>`.
The `password` option defaults to `false`.
In interactive terminals, `question(prompt, { onEscape, signal })` calls
`onEscape` when Esc is pressed while that question is active. The callback can
abort its controller to end the question with an `AbortError`. It works with
both ordinary and password input; omitting it preserves normal readline behavior.

The host application defines product commands, labels, layout and controller
calls. `@sortedyuan/tui` also exports `InlineRenderer` / `createTuiRenderer` (native
scrollback primary-screen mode with DEC 2026 synchronized output),
`StreamingMarkdown` (tail-healing incremental Markdown), zero-dependency syntax and
intra-line diff highlighting, `PasteFoldManager`, `FileMentionIndex`,
`ComposerAttachmentManager`, exploration tool grouping (`groupTranscriptItems`),
`Spinner`, `StatusBar`, and `DEFAULT_LIGHT_THEME`. See [Custom UI](../guides/custom-ui.md).

### `@sortedyuan/ui-client` / `@sortedyuan/web-ui`

`@sortedyuan/ui-client` exports the UI-neutral client protocol (including optional
`UiContextUsage.estimatedCostUsd`, `UiImageAttachmentInput`, and denial `feedback`).
Its `/application`, `/reading`, `/projection` and `/server` (including `SseEventFeed`)
subpaths provide application adapters, reading state, projections and server support.
`@sortedyuan/web-ui` provides browser workbench components with full GFM + syntax
highlighting, side-by-side diff and inline review comments, exploration tool grouping,
image attachments, `@` file autocomplete, client-side session export, and Web Locks
notification deduplication; `/styles.css` and `/assets` expose styles and asset support.
`UiClient.disconnect()` and the cleanup function returned by `mountWebUI()`
return `Promise<void>`. Await them before releasing the client or view.
Standalone transcript reader, inspector, workspace UI, and navigation `dispose()`
methods also return promises. The shell waits for accepted UI work and custom
navigation cleanup; navigation cleanup callbacks may return `void` or `Promise<void>`.
Product adapters preserve their Session/task semantics. See the
[Web UI guide](../guides/web-ui.md),
[UI client README](../../../packages/ui/client/README.md) and
[Web UI README](../../../packages/ui/web/README.md).

### `@sortedyuan/tui/keybindings`

Maps context-specific key sequences to semantic UI actions. The host owns
terminal rendering and product commands.

## Reference products

MaybeCode is included in the [15-package release list](../../../scripts/release-packages.json).
MaybeClaw, CLI and Eval CLI remain private workspace packages. See the
[release guide](../guides/npm-release.md) for verification and publication steps.

| Package                 | Purpose                                                                               | Guide                                    |
| ----------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------- |
| `@sortedyuan/maybecode` | Coding Agent, terminal/Web UI host, delegated sub-agents and reviewed team workflows  | [MaybeCode](../guides/maybecode.md)      |
| `@sortedyuan/maybeclaw` | Gateway for durable conversations, Agent adapters, event routing and channel delivery | [MaybeClaw](../guides/maybeclaw.md)      |
| `@sortedyuan/cli`       | Small application demonstrating direct Core usage                                     | [Getting started](../getting-started.md) |
| `@sortedyuan/eval-cli`  | Trusted-suite evaluation commands, reports, resume and comparison                     | [Evaluation](../guides/eval.md)          |

MaybeCode teams use local Agents and default to read-only. Coding mode edits
private copies; the host reviews and applies patches to source files. Configured
checks require separate authorization and execute with host process permissions.
See [Team coding](../guides/maybecode-team-coding.md).

MaybeClaw's `AgentGateway` composes `PluginHost`, Agent adapters, coordination and
delivery services. Its CLI, authenticated Web UI/control API and Feishu/Telegram
adapters operate on durable Gateway conversations. The private
`@sortedyuan/maybeclaw/rpc` export supports its RPC host integration.

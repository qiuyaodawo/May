# Build an Agent application

**English** | [简体中文](../../zh-CN/guides/building-an-agent.md)

Use this guide to compose an Agent with a model, validated tools, permissions,
managed Context, and Session storage. The result is a reusable definition that
your product can open and close independently of its UI.

Start with [Getting started](../getting-started.md) if you have not run an
Agent yet. The terms Agent definition, Session, Run, and Step are defined in
[Runtime and session boundaries](../architecture/runtime-session.md).

May provides two reusable, instance-scoped composition objects:

- `AgentDefinition`/`defineAgent()` captures behavior and policy independently
  from a Session; and
- `ToolRegistry` composes named tools without global mutable state.

## The composition model

```mermaid
flowchart TD
  Product[Product model, tools, instructions, and policies] --> Definition[defineAgent]
  Definition --> Open[open with Session storage and identity]
  Open --> Application[AgentApplication]
  Application --> Session
  Session --> May[May runtime]
  May --> Steps[Model requests and tool execution]
  Workspace[Optional AgentWorkspace] --> Application
  Workspace --> Catalog[SessionCatalog]
  UI[Product UI] --> Workspace
  UI --> Application
```

The important dependency rule is one-way: an executable product under `apps/`
selects packages, while reusable packages do not import that product.
MaybeCode is a reference composition, not a required superclass or runtime.

## Choose the lifecycle level first

| Start with                                | Use it when                                                                             | You must own                                                                               |
| ----------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `May` from `@sortedyuan/may/core`         | One-shot, ephemeral, or deeply embedded execution                                       | Context continuity, persistence, permissions, and shutdown above the run                   |
| `Session` from `@sortedyuan/may/session`  | You need a durable conversation identity but want to assemble lifecycle pieces manually | Runtime reconstruction, permission event persistence, discovery, and UI relays             |
| `AgentDefinition` from `@sortedyuan/may`  | Reusable behavior should open one or more independent resumable Sessions                | Collaborator lifecycle/concurrency, Session storage, metadata, and event handling          |
| `AgentApplication` from `@sortedyuan/may` | A headless product needs one active resumable Session without a reusable definition     | Product model, tools, instructions, policies, storage, and event handling                  |
| `AgentWorkspace` from `@sortedyuan/may`   | A product lets users create, list, resume, rename, or delete Sessions                   | An application factory, a `SessionCatalog`, and product-specific configuration transitions |

Most interactive products should define behavior with `defineAgent()` and open
applications from it. Call `AgentApplication.open()` directly when there is no
benefit to reusing the definition/open split. Use Core directly only when its
deliberately small boundary is the feature you need. Do not layer a second
`Session` around `AgentApplication`: the application already owns one.

## Required and optional inputs

`defineAgent()` requires the behavior-level inputs that
`AgentApplication.open()` would otherwise receive directly:

- a `Model`;
- a `PermissionPolicy`.

`AgentDefinition.open()` then requires a `SessionStore`. It also accepts the
Session-bound `sessionId`, `resume`, `fork`, `metadata`, and `contextMetadata` options.
Those values are intentionally rejected as definition options so one
definition cannot accidentally capture one conversation's identity.

`fork: { sessionId, positionSeq }` creates an independent Session at an available
position returned by `branchPositions()`. Skills activation follows that position.
Definitions declare additional transferable state using `forkStateKeys` and
`forkPluginIds`, and adapt resource locations with `forkStateTransform`;
permission grants, active resources and unconsumed input remain
independent. A workspace factory receives `selection.fork`, `selection.workspace`
and optional `selection.metadata`. The host uses those values to rebuild the
application for the requested directory. `workspacePaths` adds related worktree
directories to Session discovery and branch-tree browsing.

Everything else is a deliberate optional choice:

- `tools` defaults to no product tools;
- `toolExecutor` defaults to direct execution beneath the permission wrapper;
- `toolScheduler` defaults to Core's sequential scheduler;
- tracing is disabled unless a `tracer` is supplied; `traceAttributes` adds
  caller-owned, content-free labels to every Run;
- `instructions` defaults to no system instructions;
- `contextFactory` defaults to `InMemoryContextFactory`;
- Context budgets and compaction are disabled unless configured;
- an opened Session is new unless both `sessionId` and `resume: true` are supplied;
- the bounded `session_history` tool is installed only when
  `sessionHistory` is an options object;
- tool-presentation metadata is produced only when the product supplies
  `createToolPresentation`.

When calling `AgentApplication.open()` directly, group the inputs by responsibility.
Pass the store under `session`, the model and tools under `runtime`, the Context
factory under `context`, and permission policy under `permissions`. Supply
plugin definitions as `plugins.items` and the tracer as `tracing.tracer`.

## Define behavior once, then open Sessions

Create `agent.ts` in an ESM TypeScript application configured as described in
[Getting started](../getting-started.md). The factory below defines the Agent;
it receives a real model adapter from its caller. The later provider and
submission snippets show the remaining application operations.

Required workspace dependencies for this file are:

```json
{
  "dependencies": {
    "@sortedyuan/may": "workspace:*"
  }
}
```

```ts
import { defineAgent, type AgentDefinition } from "@sortedyuan/may";
import { InMemoryContextFactory, PruneOldToolResultsStrategy } from "@sortedyuan/may/context";
import { ToolRegistry, type Model, type Tool } from "@sortedyuan/may/core";

const lookup: Tool<{ key: string }, { value: string | null }> = {
  name: "lookup",
  description: "Look up a value in the product's read-only data source",
  inputSchema: {
    type: "object",
    properties: { key: { type: "string" } },
    required: ["key"],
    additionalProperties: false,
  },
  parse(input) {
    if (typeof input !== "object" || input === null || !("key" in input) || typeof input.key !== "string") {
      throw new TypeError("key must be a string");
    }
    return { key: input.key };
  },
  async execute({ key }, context) {
    context.signal.throwIfAborted();
    return { value: key === "status" ? "ready" : null };
  },
};

export function createExampleAgent(model: Model): AgentDefinition {
  const prune = new PruneOldToolResultsStrategy({
    keepRecentToolResults: 4,
    minimumResultBytes: 2_048,
  });
  const tools = new ToolRegistry([lookup]);

  return defineAgent({
    model,
    tools,
    instructions: [
      "You are Example Agent.",
      "Use lookup when a requested value may exist in the data source.",
      "Do not invent missing values.",
    ].join("\n"),
    permissionPolicy: ({ tool }) => (tool.name === "lookup" ? "allow" : "deny"),
    contextFactory: new InMemoryContextFactory(),
    contextBudget: {
      contextWindowTokens: 64_000,
      outputReserveTokens: 4_096,
      toolReserveTokens: 2_048,
      safetyMarginTokens: 1_024,
      compactTriggerRatio: 0.9,
    },
    compactionStrategy: prune,
    autoCompactionStrategies: [prune],
    sessionHistory: {
      maxEvents: 50,
      maxOutputBytes: 32 * 1_024,
      maxEventBytes: 8 * 1_024,
    },
    maxSteps: 16,
  });
}
```

In the application's entry point, import `createExampleAgent` from `./agent.js`.
Initialize `model`, `store`, and `workspace` before using this opening snippet.
The [provider](#model-and-provider), [storage](custom-storage.md), and
[event-consumption](#consume-one-ordered-application-stream) sections describe
those operations and the required shutdown:

```ts
const agent = createExampleAgent(model);
const application = await agent.open({
  store,
  metadata: { workspace, agent: "example" },
  contextMetadata: { workspace },
});
```

The returned `AgentDefinition` is easy to test, and it makes every
behavior-changing choice reviewable in one place. Its tool iterable is
snapshotted by `defineAgent()`; changing `tools` later would not affect it.
Every call to `open()` gets an independent application and Session, but
captured collaborators such as `model` and `InMemoryContextFactory` remain
caller-owned and shared. Do not concurrently open applications from a
definition unless those stateful collaborators support that use. The
64,000-token budget above is an example value, **not** a statement about every
model. Use limits documented by the selected provider/model; reserve enough
space for output and expected tool payloads.

## Make each composition decision explicitly

### Model and provider

Core depends on the provider-neutral `Model` interface. Select one concrete
adapter at the product boundary, add its package as a direct dependency, and
keep secrets outside Session metadata and instructions.

For example, a DeepSeek entry point can construct the model before calling the
factory:

```ts
import { DeepSeekModel } from "@sortedyuan/providers/deepseek";

const apiKey = process.env.DEEPSEEK_API_KEY;
const modelName = process.env.DEEPSEEK_MODEL;
if (!apiKey || !modelName) {
  throw new Error("Set DEEPSEEK_API_KEY and DEEPSEEK_MODEL");
}

const model = new DeepSeekModel({ apiKey, model: modelName });
```

This snippet additionally requires
`"@sortedyuan/providers": "workspace:*"`. Other built-in provider subpaths
are listed in the [configuration reference](../reference/configuration.md). Provider
adapters normalize output into Core events but retain responsibility for
provider request formats, supported content, retries, and native continuation
state.

### Instructions

Instructions are product policy. They should describe the Agent's role,
boundaries, available workflow, and required output behavior without embedding
secrets.

For a coding product, `@sortedyuan/coding-tools/instructions` can safely compose a
default system prompt with bounded runtime and workspace instruction files.
Generic products can load or generate their own string. On Session resume,
the application uses the instructions supplied by the **current** product
configuration; Session history is not a frozen copy of the entire Agent
definition.

### Tools

A Tool owns one capability, its JSON Schema, optional input parser, execution,
and cancellation behavior. Prefer a strict `parse()` implementation even when
the schema is also supplied: the parser gives the executor a validated,
typed value and rejects malformed provider output at runtime.

Tool names must be unique within a runtime. `May` rejects duplicate names, and
`AgentApplication` reserves `session_history` when that optional tool is
enabled. Use the instance-scoped `ToolRegistry` when composing feature groups:
its constructor, `register()`, atomic `registerAll()`, `clone()`, and static
`compose()` reject ambiguity with `DuplicateToolNameError`. It is itself an
`Iterable<Tool>`, so definitions, applications, and Core accept it directly.
There is deliberately no process-global registry.

```ts
const tools = ToolRegistry.compose(filesystemTools, searchTools);
tools.register(reviewTool);

if (tools.has("review")) {
  console.log(tools.names());
}
```

Both `May` and `AgentDefinition` snapshot iterable membership at construction;
direct `AgentApplication.open()` snapshots tools while opening. A later
registry mutation therefore affects only future consumers that receive that
registry, not an existing definition or runtime. Registries preserve original
Tool identity, but descriptor fields must remain stable after registration;
they detect replacement of a name, description, schema reference, parser, or
executor rather than deep-cloning the Tool. See
[Custom tools](custom-tool.md#registry-composition-and-lookup) for the lookup
and snapshot API.

Tool execution receives an `AbortSignal` and can report live progress through
`context.report(...)`. Respect cancellation in I/O and subprocesses. Ordinary
tool failures become model-visible error results so the model may recover;
reserve fatal errors for infrastructure that cannot safely continue.

Cross-cutting execution behavior belongs at Core's `ToolExecutor` seam.
`AgentApplication` accepts a `toolExecutor` and wraps it with its permission
executor, so logging, sandbox dispatch, or timeouts can be injected without
changing every Tool.

Scheduling is a separate Core seam. `AgentApplication` also accepts an optional
`toolScheduler` and forwards it to `May`; `AgentDefinition` captures both
execution collaborators. The default is sequential. Use a parallel or custom
scheduler only when its tools and executor are concurrency-safe and it
preserves Core's outcome-ordering and at-most-once contracts.

<a id="permissions-are-not-a-sandbox"></a>

### Permission decisions and execution limits

The `PermissionPolicy` runs after tool input is parsed and before execution:

```ts
const permissionPolicy = ({ tool, input }) => {
  if (tool.name === "read") return "allow";
  if (tool.name === "write") {
    return {
      decision: "ask",
      grantKey: `write:${JSON.stringify(input)}`,
    };
  }
  return "deny";
};
```

`"allow-session"` is available only for a scoped ask with a `grantKey`; grants
live in the application's permission executor and disappear when it closes.
The policy is still evaluated on later calls, so a later `"deny"` wins.

When the policy asks, an event handler must surface the request and call:

```ts
await application.resolveApproval(requestId, "allow");
// 其他决定："allow-session" 或 "deny"。
```

Approval determines whether an operation may run. It does not constrain what
an allowed process, network request, or filesystem operation can affect. For
untrusted execution, supply a restricted execution backend at the tool or
`ToolExecutor` boundary in addition to permissions. In particular,
`@sortedyuan/coding-tools` documents that its shell tool is not a sandbox.

### Context and compaction

Context is the current model-visible view, not the durable audit log.
`InMemoryContextFactory` is the default and can expose inspection plus manual
and automatic compaction through its controller.

Choose these separately:

1. **Budget:** model window minus output, tool, and safety reserves.
2. **Manual strategy:** `compactionStrategy` used by an explicit
   `application.compactContext()` call.
3. **Automatic chain:** ordered `autoCompactionStrategies` tried when the
   configured trigger is reached.
4. **Native compaction:** `providerNativeAutoCompaction: true` includes a
   model adapter's native compactor only when no explicit automatic chain is
   supplied. If exact ordering matters, wrap it with
   `ModelContextCompactionStrategy` and include it in your explicit chain.

The framework persists a changed compacted view as a Session event before
continuing. Older durable facts remain in history. If the Agent needs details
that compaction removed from the model view, enable the bounded
`session_history` tool or provide another retrieval mechanism.

### Session storage

Select storage by deployment boundary:

- `InMemorySessionStore`: deterministic tests, demos, or process-local work;
- `FileSessionStore` from `@sortedyuan/may/session/file-store`: local plaintext JSONL
  across restarts;
- a product implementation of `SessionStore`: databases, encryption, remote
  storage, or stronger concurrency requirements.

The built-in file store assumes one active writer per Session. Do not promise
multi-process or distributed coordination on top of it without adding that
control in your product or backend.

Session metadata should contain stable, non-secret facts needed to validate a
resume. Use `validateSession` to reject a history that belongs to an
incompatible workspace or product. Models, API keys, executable Tool objects,
and session permission grants are supplied at runtime. Persistent permission
rules use a separate configured rule store; see [Permission policies](permission-policy.md).

### Tool presentation metadata

Some UIs need information, such as a diff, before asking for approval. Supply
`createToolPresentation(check)` to return namespaced, versioned, JSON-safe
metadata. `AgentApplication` records it before permission evaluation and emits
`tool.presentation` live. Session deliberately excludes it from the
model-visible conversation.

The product owns the `kind`, `version`, and data schema. Decode persisted data
defensively. Coding products can reuse change-preview helpers from
`@sortedyuan/coding-tools/change-preview`.

### Observability and tracing

Supply a Core `Tracer` directly or use `BasicTracer` from the optional
`@sortedyuan/observability` package. Core then creates content-free Run, model,
Context, tool, and permission spans and propagates `TraceContext` to model and
tool adapters. Keep custom attributes bounded and free of prompts, tool data,
credentials, or other sensitive content.

Tracing is operational and fail-open: it can be sampled or dropped and cannot
replace Session history or permission records. The product that creates a
processor owns its final `forceFlush()`/`shutdown()`; an application never
closes a potentially shared processor. See
[Observability and tracing](observability.md) for configuration and span names.

## Consume one ordered application stream

A long-lived UI normally starts one relay immediately after opening the
application:

```ts
const relay = (async () => {
  for await (const event of application.events) {
    switch (event.type) {
      case "run.event":
        renderRunEvent(event.event);
        break;
      case "permission.event":
        await handlePermissionEvent(event.event);
        break;
      case "tool.presentation":
        renderToolPresentation(event.presentation);
        break;
      case "context.compacted":
      case "context.compaction.failed":
        renderContextNotice(event);
        break;
    }
  }
})();

try {
  const run = await application.submit({ input: "Inspect the current state" });
  const result = await run.result;
  renderFinalMessage(result.message);
} finally {
  await application.close();
  await relay;
}
```

`renderRunEvent`, `handlePermissionEvent`, and the other functions above are
intentionally product/UI functions; May does not prescribe them. A terminal
product can use the Agent transcript from `@sortedyuan/tui`, while a graphical or
remote client can consume the same headless stream directly.

Treat the stream as live observation:

- correlate run events by `runId` and order them by `seq`;
- tolerate gaps in high-volume text, reasoning, output, or progress deltas
  when a bounded queue is under pressure;
- use `run.result` and `application.history()` for authoritative finalized
  data;
- keep consuming while an approval may be requested;
- handle a rejected result even when a terminal failure event was rendered.

Only one Agent operation may be active per `AgentApplication`. `cancel()`
cancels the active run or compaction. `retry()` is valid only when the latest
run failed and continues without appending a duplicate user message.

<a id="single-session-or-workspace"></a>

## Add Session navigation

Use `AgentApplication` alone if a product has one known Session at a time and
stores its id elsewhere. Add `AgentWorkspace` when the product needs discovery
and switching.

The following local composition requires the same application dependencies as
the factory above and uses the `@sortedyuan/may/session` and
`@sortedyuan/may/session/file-store` export paths:

```ts
import { AgentWorkspace } from "@sortedyuan/may";
import { FileSessionCatalog } from "@sortedyuan/may/session";
import { FileSessionStore } from "@sortedyuan/may/session/file-store";
import { join } from "node:path";

const stateDirectory = join(process.cwd(), ".may");
const store = new FileSessionStore(join(stateDirectory, "sessions"));
const catalog = new FileSessionCatalog(join(stateDirectory, "catalog.json"));
const agent = createExampleAgent(model);

const workspace = await AgentWorkspace.open({
  workspace: process.cwd(),
  store,
  catalog,
  autoResume: true,
  openApplication: ({ sessionId, resume }) =>
    agent.open({
      store,
      metadata: { workspace: process.cwd(), agent: "example" },
      contextMetadata: { workspace: process.cwd() },
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(resume ? { resume: true } : {}),
    }),
});

try {
  const run = await workspace.submit({ input: "Read the status value" });
  await run.result;

  const summaries = await workspace.listSessions();
  const newSessionId = await workspace.newSession();
  await workspace.resumeSession(summaries[0]?.id ?? newSessionId);
} finally {
  await workspace.close();
}
```

`SessionStore` contains the complete event histories. `SessionCatalog` is a
separate lightweight index for listing and selecting them; catalog entries are
not appended to model Context. The built-in file Catalog stores a base JSON
snapshot plus append-only operation files and does not compact those operation
files automatically. See [Configure Session storage](custom-storage.md#local-storage-maintenance)
for maintenance steps.

`AgentWorkspace` serializes submission and Session mutations, emits
`session.changed`, and keeps catalog summaries current. A product that changes
models or other runtime configuration can use `transitionApplication()` to
open a replacement application on the same Session. It should keep profile
selection and other product state outside the generic workspace.

## History, Context, events, and Catalog

These four data sets are related but not interchangeable:

| Data                         | Purpose                                                          | Durable?                                                  | Model-visible?                                                    |
| ---------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------- |
| Live application/Core events | Streaming UI, progress, approval protocol                        | No; bounded relays may drop streaming deltas              | Not by themselves                                                 |
| Session history              | Ordered finalized facts and resumable audit trail                | Yes, according to the selected store                      | Replayed facts rebuild Context; presentation metadata is excluded |
| Context                      | The current request view after selection/compaction              | Only when the application records replacement checkpoints | Yes                                                               |
| Session Catalog              | Small discovery index: id, workspace, title, preview, timestamps | According to the selected catalog                         | No                                                                |

Do not implement a transcript as the source of truth. A UI transcript is a
projection; rebuild it from durable history and then apply live events.

## Shutdown and ownership

The object that owns lower layers must close them:

- an `AgentDefinition` has no active resources or `close()` method; every
  application opened from it has its own lifecycle;
- a direct Core `RunHandle` can be cancelled, but `May` itself has no close
  method;
- an `AgentApplication` closes its active run/compaction, permission executor,
  and event relays;
- an `AgentWorkspace` closes its active application, serialized state queue,
  catalog-recording tail, and workspace event stream.

Always close in `finally`. Start a long-lived event relay before submitting,
close the owner, and then await the relay so it can observe stream completion.
Do not separately close an application owned by a workspace.

## Verify the application

Run the application with a valid provider account and the selected model's
credentials. Submit `Read the status value`. A successful tool call returns
`{ value: "ready" }`; the model's final wording may vary. Confirm that the event
consumer finishes after `close()`. For file-backed storage, reopen the saved
Session id and confirm its history is available before accepting further input.

### A practical build checklist

Before calling an Agent product complete, verify that it has explicit answers
for the following:

- **Behavior:** Which instructions are defaults, runtime additions, and
  workspace-controlled additions?
- **Provider:** Where are credentials loaded, and which model limits/content
  forms are supported?
- **Capabilities:** Are tool registries instance-scoped, duplicate-free and
  snapshotted at the intended boundary? Are inputs parsed, outputs bounded,
  and cancellations forwarded?
- **External tools:** Are MCP servers trusted, namespaced, least-privileged,
  permission-gated, and closed by their client-pool owner?
- **Safety:** Which calls allow, deny, or ask? What constrains an allowed tool
  beyond the approval prompt?
- **Context:** What is the actual model budget, what triggers compaction, and
  can the Agent retrieve omitted durable history?
- **Persistence:** Is storage in-memory, local single-writer, or a custom
  backend with the required concurrency and encryption guarantees?
- **Events:** Does one continuously running consumer handle approvals and
  terminal failures without treating deltas as authoritative?
- **Observability:** Which traces are sampled and exported, are attributes
  content-free, and which owner flushes/shuts down the processor?
- **Sessions:** How are ids discovered, metadata validated, and incompatible
  resumes rejected?
- **Lifecycle:** Who owns cancellation and `close()`, including on startup or
  rendering failure?
- **Definition ownership:** Can captured Models, Context factories, executors,
  schedulers, and policy closures safely be shared by every application opened
  from the definition?
- **Product boundary:** Could another UI or provider reuse the headless
  composition without importing application-specific rendering code?

## Related package documentation

- [`@sortedyuan/may/core`](../reference/packages.md): execution loop, Tool and Model
  contracts, live events, and executor/scheduler seams
- [`@sortedyuan/may`](../concepts/agent-application.md): headless
  single-Session and workspace lifecycle
- [`@sortedyuan/may/context`](../concepts/context-and-history.md): inspection, budgets, and
  compaction strategies
- [`@sortedyuan/may/session`](custom-storage.md): durable history, resume,
  local file store, and catalogs
- [`@sortedyuan/may/permissions`](permission-policy.md): headless policy
  and approval protocol
- [`@sortedyuan/observability`](../../../packages/observability/README.md): fail-open
  tracing, sampling, processors, and exporters
- [`@sortedyuan/mcp`](../../../packages/mcp/README.md): stdio / Streamable HTTP MCP clients and remote
  tool adapters
- [`@sortedyuan/coding-tools`](../../../packages/tools/coding-tools/README.md): bounded
  coding capabilities, instructions, previews, and shell safety boundary

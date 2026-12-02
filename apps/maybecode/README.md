# MaybeCode

[简体中文](README.zh-CN.md)

MaybeCode is a coding agent for reading projects, searching files and text,
editing code, running commands, and consulting web documentation. It provides
a retained terminal interface, a Web UI, resumable sessions, and delegated teams.

## Requirements

Use Node.js **22.16 or newer**. Container execution additionally requires
Docker Desktop or a compatible Docker runtime with a running daemon.

## Installation

Install the published package globally with npm or pnpm:

```sh
npm install --global @sortedyuan/maybecode
pnpm add --global @sortedyuan/maybecode
```

## Configure a model

Save this minimal configuration as `may.config.json` in your project. Set
`DEEPSEEK_API_KEY` in your environment to your provider API key.

```json
{
  "providers": {
    "deepseek": { "adapter": "deepseek-chat", "apiKeyEnv": "DEEPSEEK_API_KEY" }
  },
  "models": {
    "deepseek": { "provider": "deepseek", "model": "deepseek-chat" }
  },
  "defaultModel": "deepseek"
}
```

## Start

```sh
maybecode --config may.config.json .
maybecode --help
```

`--ui` accepts `retained` (the default) and `web`. Run `/web` from the terminal
to open a connected browser view. Web-only startup requires
`MAYBECODE_CONTROL_TOKEN`; see [Web UI](#web-ui-developer-preview).

## Resume a session

```sh
maybecode --config may.config.json --continue .
maybecode --config may.config.json --resume <session-id> .
```

Ordinary startup creates a new session. `/resume` opens the session picker;
saved sessions remain available across restarts.

## Approval modes

Normal mode approves `read`, `glob`, and `grep` automatically. Commands, edits,
writes, and `fetch` web requests require approval. `fetch` has a separate network
permission category, including persistent rules when enabled.
`--yolo` enables automatic approval; `--no-yolo` selects normal mode. Explicit
policy denials remain enforced. `/yolo on|off|status` controls the running host.

## Execution isolation

`apps.maybecode.execution` defaults to `{ "mode": "host" }`. Host commands run
with your account's permissions. To execute commands in a container, pull an
image before startup and configure the same image:

```sh
docker pull nixery.dev/shell/git/ripgrep/util-linux
```

```json
{
  "apps": {
    "maybecode": {
      "execution": {
        "mode": "container",
        "image": "nixery.dev/shell/git/ripgrep/util-linux",
        "network": "none",
        "memoryBytes": 1073741824,
        "cpuCount": 2
      }
    }
  }
}
```

The image must contain `bash`, `git`, `rg`, and `setsid`. Container execution
uses a non-root user, a read-only root filesystem, temporary `/tmp` storage,
disabled networking, and the configured memory and CPU limits. Only the workspace
is mounted. File tools access the same workspace from the host. Shell, search,
delegated tools, and authorized team checks use the configured execution environment.
MCP servers continue to run on the host. Missing Docker service or images stop
startup. Closing the application waits for its execution resources to terminate.

The `fetch` tool accesses public HTTP/HTTPS origins by default. Configure
`apps.maybecode.fetch.allowedOrigins` to restrict requests to specific origins;
listed origins may explicitly permit local services. `maxBytes`, `timeoutMs`,
and `maxRedirects` bound responses. Redirect destinations are checked individually.

## Delegation notifications

Automatic request and task status notices are disabled by default. Use
`/delegations notifications on|off|status` to change or inspect the current
process setting, including during a run. Set `apps.maybecode.delegationNotifications`
to `true` in configuration to enable notices at startup. Notices and `/delegations`
show status fields; complete task output remains in the saved records.
See [sub-agent delegation](../../docs/en/guides/subagent-delegation.md)
and [子 Agent 委派](../../docs/zh-CN/guides/subagent-delegation.md).

### Model updates

Model selection and reasoning effort changes use `AgentApplication.updatePlugins()`
within the existing application and Session. Updates require idle execution and no
active Goal or pending MCP interaction. Plugin resources and the runtime are
recreated; MaybeCode refreshes its service references and event subscriptions.
Conversation history, paused Goals, active Skills, durable notes and the current
permission mode remain available. Shared MCP connections remain open.

Headless hosts can call `controller.application.updateModel()` with a Model,
`modelInfo`, and optional `modelRuntimeOptions` and `contextBudget`. A configured
Model plugin retains ownership of model selection. `modelUpdateFailed` reports an
unsuccessful update; new input remains unavailable until an update succeeds.
The workspace permits retrying either the previous or the requested profile.
Closing waits for an in-progress update before releasing application resources.

### Session forks and project versions

Project workspaces use Git by default. Existing repositories retain their branch;
new projects are initialized immediately before the first approved tool that may
modify workspace files. Each modifying request saves the existing file state before
tool execution and at most one additional commit after its edits, checks and delegated
tasks. Startup and read-only requests create no checkpoints. Project directories and
filesystem roots follow the same process. UI polling reads repository identity and HEAD.
Failed and cancelled requests retain their uncommitted files. Git identity must
already be configured. Checkpoint commits are protected by `refs/may/` references.

`/fork` opens a keyboard history tree with previews and search. Choose a complete
reply and either the current workspace or a new worktree. The current workspace
retains current files and branch. A worktree starts from the selected reply's Git
version under `~/.may/worktrees/<projectId>/<worktreeId>`. Closing a Session retains
the worktree. `/worktrees` lists registered worktrees; `/worktrees open <id>` opens
one and `/worktrees delete <id>` validates its Sessions, processes, files and
unmerged commits before deletion.
Forks restore their recorded model profile and reasoning effort. Configuration
changes that select a different provider, model or adapter fail before Context
restoration. Completed Goals save their final file checkpoint after host
verification, including Runs yielded for Goal scheduling.

`/changes` browses current changes. Use `/changes run <run-id>`, `/changes session`
or `/changes commit <commit>` for other comparisons. Read-only runs and Sessions
with only read-only requests display an empty result when they have no checkpoints.
The keyboard viewer selects files, searches text and navigates diff hunks.
`R` previews restoring a selected
file from a run checkpoint, and `Y` confirms the preview. Changed files invalidate
the preview. Web UI offers the same fork, diff and restore actions. Every frontend
displays the current branch, including detached HEAD and Git errors.

Configure `apps.maybecode.git` with `autoCommit`, `readOnly`, `dataRoot`,
`worktreesRoot` and `excludedPaths`; `false` disables project Git management.
`autoCommit: false` observes an existing repository without automatic commits.
`readOnly: true` prevents Git initialization, mutations and project-changing
operations through the built-in tool permission policy. Storage roots must
remain outside the project repository. Session storage, environment credential
files and configured exclusion paths are excluded from automatic commits.
The headless `git.authorizeCommit` callback can enforce host approval policy.

Partially staged files, active history operations and submodules require user
resolution before automatic commits. External manual edits made during a request
can be included in its workspace diff. Same-directory May hosts coordinate
writes with a process lock; independent concurrent edits use separate worktrees.

### Permission modes

Start with `maybecode --yolo` to auto-approve tool requests, or `--no-yolo` to use
normal approvals even when configuration enables YOLO. The default is normal
approvals. Configure `apps.maybecode.permissionMode` as `"default"` or `"yolo"`;
an explicit startup flag takes precedence.

Use `/yolo` or `/yolo on` to enable the mode, `/yolo status` to inspect it, and
`/yolo off` to disable it. Web UI also provides a Permissions selector. Pause or
cancel active operations, including active goals, before changing modes. Changes
apply to the current workspace host and all its sessions and connected views;
they do not update configuration. Restarting uses the current startup settings.

The terminal status bar and Web UI header show `YOLO · Auto-approve` while enabled.
Notifications use `YOLO enabled`
and `YOLO disabled`. Explicit policy denials remain enforced. Tool validation,
cancellation, execution records, and MCP requests for user-provided input remain
active. Shell commands use the configured execution environment. YOLO changes
approval behavior. Team commands retain their own authorization.

### Persistent permission rules

Set `apps.maybecode.persistentRules: true` to enable rules saved in the active
project's `.may/permission-rules.json`. The default is `false`. Each worktree
uses its own file and a scope containing the local user, canonical project path,
and main Agent identity. The host shares one store across its Sessions and
releases its writer lock when it closes.

File `edit` and `write` approvals display a persistent choice for the exact
canonical file path. This choice survives Session changes and process restarts.
Shell and MCP requests retain their existing approval choices. Rules contain
scope metadata and the tool definition; file contents and tool arguments are
excluded. Changing a tool's definition or `permissionVersion` requires a new
grant. Policy denials, persistent denials and `requireApproval` continue to apply
in YOLO mode.

Use `/permissions list`, `/permissions revoke <id>`, or
`/permissions allow <id>` / `/permissions deny <id>` to manage rules. Creation
uses the selected rule's existing range and creates a new rule with its own ID.
Same-range deny rules take precedence; revoke them explicitly to permit that
range. The Web UI provides the same operations. Trusted headless hosts can
also provide an expiry when resolving a persistent approval or creating a rule.

The built-in file tools reject access to the rules file, its lock and temporary
files, including directory aliases. Rules and locks are excluded from project
Git checkpoints. A corrupt file, changed writer lock or failed write terminates
the operation. An existing lock requires operator inspection after an abnormal
process exit. See [Permission policies](../../docs/en/guides/permission-policy.md)
and [权限策略](../../docs/zh-CN/guides/permission-policy.md).

Image replies retain text/image ordering. Terminal saves embedded images and
supports Kitty/iTerm2/Sixel graphics in the terminal frontend; `/web` provides
image viewing and downloads. Windows Terminal is detected through `WT_SESSION`
and queried for Sixel support and cell dimensions. `MAY_IMAGE_PROTOCOL=sixel`
explicitly selects Sixel for a compatible terminal.
See [Image replies](../../docs/en/guides/images.md) /
[图片回复](../../docs/zh-CN/guides/images.md).

`/goal start [--max-runs N] [--tokens N] [--duration-ms N] -- <objective>` starts a
durable goal. Use `/goal status`, `/goal pause`, `/goal resume` and `/goal cancel`
in the terminal frontend or the Web UI. New user input pauses active goals.
Run count and active execution time have no default limits; the corresponding
flags apply only when specified. Saved goals retain their recorded budgets.
See [Goals](../../docs/en/guides/goals.md) and
[目标管理](../../docs/zh-CN/guides/goals.md) for budgets, permissions and recovery.

MaybeCode is a coding-agent application assembled from May's Core, application,
session, permission, provider, configuration, coding-tool and UI packages.
It offers a terminal frontend and a developer-preview Web UI.

In the retained TUI, the mouse wheel scrolls the conversation by three rows per
event while preserving editor focus and draft text. Scrolling up keeps the
reading position as new output arrives; reaching the bottom resumes following
new output. Keyboard Up/Down in the editor navigates input history. Press Tab
to focus the transcript and use Up/Down, PageUp/PageDown, Home, or End to browse.
Mouse scrolling requires a terminal supporting xterm mouse reporting.

Press `Ctrl+G`, then `R` to place the current turn's completed final reply body
at the top of the conversation, after its thinking and tool activity. This works
with keyboard focus in either the editor or conversation and preserves the
draft. The reading position stays at the reply start until you scroll; repeated
use returns to the same start. While the current turn has no completed final
reply, the status shows `No final reply yet`. The shortcut also works in resumed
sessions and for replies longer than the normal scroll buffer.

## Web UI (developer preview)

Type `/web` in the terminal frontend to open the current workspace and Session
in the default browser. The terminal shares live output, approvals, model selection
and Session changes with the Web UI. Repeating `/web` opens the same service with
a fresh one-time connection link. No token environment variable is needed. After
refreshing or disconnecting a page, run `/web` again to connect. Closing a page
leaves the task running; exiting the terminal closes the application and Web
service. MCP forms and authorization interactions can be handled in either frontend.

The Web composer supports the same application slash commands and argument
completion as the terminal. Use Arrow Up/Down to select a suggestion and Tab to
complete it. Commands produce local UI output and do not become model messages.
`/model` manages model selection and the default profile; `/effort` opens the
reasoning-effort selector. The composer also exposes model and effort dropdowns.
`/resume` provides resume, rename and confirmed deletion of inactive sessions.
The sidebar selects the current session directly. Other sessions expose a trash
icon on hover or keyboard focus, with confirmation before deletion. Touch devices
keep the icon visible. The current session cannot be deleted. All connected pages
follow session changes from Web or TUI. Finish or cancel a run or MCP interaction
before switching, creating or deleting sessions.
`/skills`, `/mcp`, `/recovery`, `/retry`, `/instructions`, `/status`, `/context` and
the `/compact` strategies use the shared controller. `/details` and `/thinking`
control page presentation. `/quit` and `/exit` request confirmation before closing
the host, including a connected TUI.

MCP form/review responses require a preview and explicit confirmation. URL requests
require consent before showing an external link and a separate action to resume.
Cancellation remains available while commands wait for interaction. Responses are
bound to the active request and Session and are not added to model history.
Standalone `--ui web` also enables these interactions. The `team` and `mcp login`
CLI subcommands retain their separate entry points.

The `/web` service uses an available loopback port and generates its control token
in memory. The browser link contains a separate one-time ticket that expires after
60 seconds. The page removes the ticket from its URL before exchanging it for the
token; the token stays in page memory. Startup errors appear in the terminal.

Run `pnpm maybecode --ui web [workspace]` with `MAYBECODE_CONTROL_TOKEN` set to a
random 32..256-character printable ASCII value. It serves an authenticated,
loopback-only workspace on port 3940 (`--port` overrides it). The shared Web shell
supports messages, live tool output, approvals, coding Diff previews, cancellation,
session management, model selection and the shared application command interface.
Coding Diff previews render structured addition and deletion counts directly from tool metadata, distinguish patch headers from code lines starting with `++` or `--`, support keyboard scrolling on the preformatted container, and maintain responsive layouts without horizontal page overflow at 320 px viewport widths.
The default remains the retained TUI. See the [English Web UI guide](../../docs/en/guides/web-ui.md)
or [简体中文指南](../../docs/zh-CN/guides/web-ui.md) for commands and current limits.

## Plugin composition

`src/plugins/application.ts` defines application features and service selection;
`src/plugins/resources.ts` defines workspace resource ownership and the shared
MCP and tracing providers supplied to each Session. `openConfiguredMaybeCode`
uses these factories directly.

MaybeCode selects Model, Context, Permission, Skills, Goals, History Memory,
Delegation, and Workspace Files plugins for each application. Optional MCP and
Observability plugins belong to the configured workspace host and contribute
their services to each Session. Sessions in the same workspace reuse MCP
connections. Each worktree owns its configured MCP connections and stdio working
directories; returning to a workspace reuses them. All workspaces share the tracing
processor. Closing the host releases every workspace connection and the processor.

`openConfiguredMaybeCode({ plugins, ... })` accepts custom plugins. A selected
plugin replaces a default with the same id or provided service token; the host
validates the complete dependency graph. `goals: false`, `subagents: false`, and
`skills: false` retain their independent disable controls. Configured MCP and
tracing also retain their existing disable options. `getService(token)` exposes
enabled application services for programmatic hosts.

Service selection uses both scope and id. A host service with the same id as an
application service can coexist with the application's default provider. A
selected Model plugin supplies the active Model and may also supply `modelInfo`;
Context and delegation budgets use its Model limits, with explicit
`contextBudget` taking priority. Model metadata is unknown when that service is
absent. Configured startup accepts a selected Model without configured profiles.

Workspace MCP commands and events use the active application's `mcpService`.
An application-owned MCP plugin creates and closes its connection for each
Session; configured shared MCP providers retain their workspace-owned connection
across Session changes. Custom MCP providers replace configured MCP resources.

Reusable implementations live in `@sortedyuan/may/goals/plugin`,
`@sortedyuan/may/history-memory`, `@sortedyuan/coordination/delegation`, `@sortedyuan/mcp/plugin`, and
`@sortedyuan/observability/plugin`. Model, Permission, Skills, and Runtime factories live
in `@sortedyuan/may/services/models`, `@sortedyuan/may/services/permissions`,
`@sortedyuan/may/services/skills`, and `@sortedyuan/may/services/runtime`.

## Product boundary

MaybeCode is a product composition layer. Generic lifecycle does not live in
the app:

- `@sortedyuan/may/core`'s instance-scoped `ToolRegistry` composes the coding tools;
- `@sortedyuan/may`'s `defineAgent()` captures reusable behavior, while its
  application/workspace layer owns run/retry/cancel, approval relaying,
  Session history, Context compaction persistence, closing, session switching,
  and Catalog summaries;
- `@sortedyuan/tui/transcript` projects live and restored Agent events, and
  `@sortedyuan/tui/tool-renderers` supplies an instance-scoped renderer registry;
- `@sortedyuan/coding-tools/instructions` loads bounded, path-safe instruction files;
- the generic list-selection and Slash-command state models also live in
  `@sortedyuan/tui`.

The app retains the decisions that define the MaybeCode product: its prompt and
instruction composition, default coding tools and permission policy, coding
change previews, model profiles and reasoning effort, compaction strategy
order, concrete commands, product event compatibility, terminal layout, theme,
and picker workflows. This separation makes the extracted components reusable;
it does not make MaybeCode or the `0.1.0` APIs production-stable.

## Noninteractive multi-agent teams

`maybecode team run "Inspect this module" --workspace <path>` defaults to two
independent read-only workers and a supervisor. Teams have isolated workspace
copies, shared model-call/token limits, durable task state, and immutable output
artifacts. `--preset supervisor|pipeline|parallel` or `--plan <json>` selects
roles, configured models, tool grants, and dependencies using the same runtime.

New teams distinguish execution completion from acceptance. Structured reports
retain file/line evidence; exact configured checks produce `passed`, `failed`,
or `unverified` acceptance. No checks means completed execution may exit `0`
while acceptance remains unverified. With configured checks, successful exit
also requires passing acceptance. `team verify <id>` explicitly runs checks;
status and recovery never replay them.

`--mode coding` allows explicitly listed editing tools in private task copies.
`--allow-checks` separately authorizes exact configured test processes. Checks
inherit `apps.maybecode.execution`, including container restrictions when selected.
MCP and model-controlled source application stay disabled.
`team diff <id> --tasks <task-ids>` exports a reviewable patch; only
`team apply <id> --patch <patch-id> --confirm <digest>` can apply it after human
review. Another task's passing checks never verify an unchecked patch task.

`team status`, `resume`, and `cancel` remain available. `team retry <id> --task ...
--finding ...` and `team reconcile <id> --resolution ...` first show a review digest;
repeating with `--confirm <digest>` records the authorized change without
starting agents. A retry queues one fresh attempt, followed by a separate
`resume`; reconciliation never invents success, discards unknown effects, or
resets budgets. Existing v1 teams keep their original read-only
`resume`/`status`/`cancel` behavior without a silent authority upgrade.

Guides:

- Teams: [English](../../docs/en/guides/maybecode-team.md) / [简体中文](../../docs/zh-CN/guides/maybecode-team.md)
- Plans: [English](../../docs/en/guides/maybecode-team-plan.md) / [简体中文](../../docs/zh-CN/guides/maybecode-team-plan.md)
- Verification: [English](../../docs/en/guides/maybecode-team-verification.md) / [简体中文](../../docs/zh-CN/guides/maybecode-team-verification.md)
- Coding: [English](../../docs/en/guides/maybecode-team-coding.md) / [简体中文](../../docs/zh-CN/guides/maybecode-team-coding.md)
- Recovery: [English](../../docs/en/guides/maybecode-team-recovery.md) / [简体中文](../../docs/zh-CN/guides/maybecode-team-recovery.md)

## Custom UIs

`MaybeCodeController` is the headless UI boundary. A custom terminal, desktop,
or remote UI sends user actions through its methods and renders its
`AsyncIterable<MaybeCodeEvent>` stream:

```ts
import { openConfiguredMaybeCode, type MaybeCodeController } from "@sortedyuan/maybecode";

const controller: MaybeCodeController = await openConfiguredMaybeCode({
  configPath: "may.config.json",
});

const observation = (async () => {
  for await (const event of controller.events) {
    console.log(event);
  }
})();

try {
  console.log(controller.application.modelInfo);
  await (
    await controller.submit({ input: "Inspect this workspace." })
  ).result;
} finally {
  await controller.close();
  await observation;
}
```

The controller covers submission, steering, cancellation, approvals, sessions,
history, session rename/deletion, and context inspection/compaction.
`controller.application` is the application of the active Session; read its
state there, for example `application.getGoal()`, `application.modelInfo`,
`application.instructions`, `application.listSkills()` and
`application.getDelegationState()`. A Session change replaces it, so read it again
after switching. `controller.transition(action)` runs a state change on the
Session queue of the active application. The package exports only
`runMaybeCode`, `openConfiguredMaybeCode`, `MaybeCodeController` with its event
types, and `MaybeCodeUsageError`; a custom UI defines its own command system on
top of the controller.

Ordinary input submitted during execution cancels the current operation, waits
for its cancellation to finish, and starts the new input in the same Session.
Use `/steer <message>` to keep the current Step running: the additional input is
saved in FIFO order and reaches the Agent after the Step, including its tools
and approvals, finishes. An idle `/steer` starts a new Run. If the Run completes
or yields before accepting all queued input, MaybeCode starts the remaining
inputs in order after the active operation finishes.

`/stop`, the Web cancel control, and `Ctrl+C` without a text selection cancel the
current operation and every queued input. Cancelled steering inputs remain in
history and are not submitted again automatically. To use one later, explicitly
send the message again. These rules apply to the terminal frontend, Web UI,
and `MaybeCodeController.submit()` / `steer()`. General `AgentApplication.submit()`
continues to require that the application has no active operation.

The terminal frontend uses `@sortedyuan/tui/keybindings` to map
context-specific key sequences to semantic actions. Custom UIs may reuse that
resolver or provide their own keyboard and interaction system.

The retained-screen frontend is the default terminal frontend. It supports Slash-command completion and a `/resume` dialog with search (`/`),
rename (`r`), delete (`d`), and resume (`Enter`) actions. It also renders safe
terminal Markdown and uses specialized, collapsible renderers for `read`,
`shell`, `edit`, and `write`.

Retained-view display shortcuts use the leader key `Ctrl+G`:

- `Ctrl+G`, then `D` toggles tool output and unified diff details.
- `Ctrl+G`, then `T` toggles reasoning-block visibility.

After the leader, MaybeCode waits for the next key without a time limit. Escape,
focus changes, mouse navigation, and opening a dialog cancel that sequence and
clear its hint. Waiting for the next key preserves the conversation's position.

Drag to select text in the input editor or conversation. `Ctrl+C` copies the
selection; without a selection it interrupts the run or exits an idle interface.
The editor supports `Ctrl+A` to select all, `Ctrl+X` to cut, `Ctrl+V` to paste,
Shift+arrows and Shift+Home/End to extend selections, and Home/End to move to the
current logical line's beginning/end. Typing, deletion and paste replace selected
text. Conversation selection preserves code indentation and original line breaks.
Drag at the viewport edge to scroll while selecting. Terminal-native paste also
works through bracketed paste.

Set `MAY_TUI_LEADER` to a single modified key such as `ctrl+g`; editing shortcuts
`ctrl+a`, `ctrl+c`, `ctrl+v`, and `ctrl+x` are reserved. Shortcut hints reflect the
effective binding. Set `MAY_CLIPBOARD` to `auto` (default), `system`, `osc52`, or
`disabled`. Local `auto` uses the system clipboard. Over SSH, explicitly enable
`osc52` with a terminal configured to permit clipboard writes; paste using the
terminal's paste command. OSC 52 cannot confirm receipt by the terminal. Host
terminal shortcuts take precedence over keys sent to the application.

The same display actions are available as TUI-local `/details` and `/thinking`
commands. They are handled by the retained frontend and do not enter the agent
controller or session history.

Press `Tab` to focus the transcript. In transcript focus, `J`/`K` selects the
next/previous tool, `Enter` or `Space` toggles only that tool, and arrow or page
keys scroll. Expanding a historical tool detaches from end-following so its
header stays in view; submitting a new prompt resumes following the live run.

## Run

Configure a built-in provider in `~/.may/config.json`, then run:

```sh
pnpm maybecode
pnpm maybecode /path/to/workspace
pnpm maybecode --continue /path/to/workspace
pnpm maybecode --resume <id> /path/to/workspace
```

A normal launch always starts a new session. Use `--continue` to resume the
most recent session for the workspace, or `--resume <id>` to select a specific
session. Starting a new session does not delete or overwrite older sessions;
they remain available through `/resume`.

The public `@sortedyuan/maybecode` package exposes the `maybecode` executable. Its
complete package graph can be packed, installed in a fresh consumer project, and
launched outside this repository with:

```sh
pnpm test:package:maybecode -- --directory /path/to/temporary-parent
```

The smoke test builds and packs MaybeCode plus all transitive May workspace
packages, installs those local tarballs into an isolated consumer project, and
verifies both `maybecode --help` and an interactive start/quit cycle. External
dependencies reuse the pnpm store when available; missing versions are downloaded
from the registry because the consumer resolves its own dependency graph.

In Git Bash on Windows, use forward slashes or quote backslash paths. An
unquoted `E:\code\project` is changed by Bash before MaybeCode receives it:

```sh
pnpm maybecode E:/code/project
pnpm maybecode /e/code/project
pnpm maybecode 'E:\code\project'
```

MaybeCode creates configured models through `@sortedyuan/providers`. Provider names
identify configured connections; adapters identify protocols. Its built-in
adapter registry supports `deepseek-chat`, `zhipu-chat`, `kimi-chat`,
`anthropic-messages`, `openai-responses`, and `openai-chat-completions`.

Optional model limits let MaybeCode report context-window usage:

```json
{
  "providers": {
    "deepseek": {
      "adapter": "deepseek-chat",
      "apiKeyEnv": "DEEPSEEK_API_KEY",
      "baseURL": "https://api.deepseek.com"
    }
  },
  "models": {
    "deepseek-chat": {
      "provider": "deepseek",
      "model": "deepseek-chat",
      "contextWindowTokens": 64000,
      "maxOutputTokens": 8192
    }
  },
  "defaultModel": "deepseek-chat"
}
```

Interactive MaybeCode retries transient model requests up to three total attempts by
default. Team mode disables this transparent retry wrapper so every physical
provider call is metered. Interactive retries apply to one model request rather than the whole agent run, so
tools completed in earlier steps are not replayed. Configure the backoff under
`apps.maybecode.retry`, or set it to `false` to disable automatic retries:

```json
{
  "apps": {
    "maybecode": {
      "retry": {
        "maxAttempts": 3,
        "baseDelayMs": 500,
        "maxDelayMs": 8000,
        "jitterRatio": 0.2
      }
    }
  }
}
```

HTTP 408, 409, 429, server failures, common network failures, and provider
overload events are retried. Authentication, request-validation, protocol, and
cancellation failures are not. Provider `Retry-After` hints are respected up
to `maxDelayMs`.

MaybeCode tracing is disabled when `apps.maybecode.observability` is absent or
`false`. Configure an object to write content-free completed spans to JSONL:

```json
{
  "apps": {
    "maybecode": {
      "observability": {
        "enabled": true,
        "exporter": "file",
        "file": "traces/traces.jsonl",
        "samplingRatio": 1,
        "retentionDays": 60,
        "batch": {
          "maxQueueSize": 2048,
          "maxExportBatchSize": 512,
          "scheduledDelayMs": 5000
        }
      }
    }
  }
}
```

`file` is a base path. MaybeCode inserts the local `YYYY-MM-DD` before its
extension and writes one file per calendar day. Relative paths use the
MaybeCode data directory, so the default output is
`~/.may/maybecode/traces/traces-YYYY-MM-DD.jsonl`. On the first export of each
day, files from calendar dates outside the latest 60 days are removed;
`retentionDays` can override that positive-day limit. Unrelated files and the
current 60-day window are left untouched.

MaybeCode flushes and shuts down the batch processor after its workspace
closes. The preview span schema is not an audit contract. Trace files contain
operational ids, tool/model names, counts, timings, statuses, usage, and
decisions, but no prompts, reasoning, or tool input/output from built-in
instrumentation.

MaybeCode can also add tools from local MCP stdio or remote Streamable HTTP servers:

```json
{
  "apps": {
    "maybecode": {
      "mcpServers": {
        "workspace": {
          "command": "node",
          "args": ["tools/mcp-server.mjs"],
          "cwd": ".",
          "required": false,
          "env": { "ACCESS_TOKEN": "${MCP_ACCESS_TOKEN}" }
        },
        "remote": {
          "transport": "streamable-http",
          "url": "https://mcp.example.com/mcp",
          "headers": { "Authorization": "Bearer ${MCP_REMOTE_TOKEN}" },
          "required": false
        }
      }
    }
  }
}
```

Discovered tools are exposed as `mcp__workspace__<tool>`, composed with the
built-in coding tools, and require approval under the default policy. Relative
working directories use the active workspace. Environment references in `env` and HTTP `headers` must
exist when MaybeCode starts. The client pool and its child processes close with
the workspace; with tracing enabled, disconnect spans are flushed afterward.
See the bilingual [MCP guide](../../docs/en/guides/mcp.md) for timeout options,
security, protocol negotiation, and remaining limitations. HTTP uses automatic
modern/legacy negotiation by default; stdio keeps the legacy handshake unless
`protocolMode: "auto"` is requested. HTTPS is required except for loopback;
redirects and automatic tool-call retries are disabled. Static headers are
supported; native OAuth login/refresh/logout is available through `maybecode mcp login`,
`status`, and `logout`. See [MCP authentication](../../docs/en/guides/mcp-auth.md)
for OS-keyring-backed storage, origin allowlists, and public client registration.

Use `/mcp` to inspect every configured server, its required/optional state,
negotiated protocol version, discovered tools, connection diagnostics, and bounded stdio stderr.
MCP lifecycle events are also forwarded through `MaybeCodeController.events`.

OpenAI compaction is opt-in. `serverCompactThreshold` enables provider-side
context management on normal Responses requests, while
`apps.maybecode.autoCompaction.mode: "provider-native"` selects the model's
native compactor as an independent automatic mode:

```json
{
  "providers": {
    "openai": {
      "adapter": "openai-responses",
      "apiKeyEnv": "OPENAI_API_KEY",
      "options": {
        "reasoningEffort": "high",
        "reasoningSummary": "auto",
        "serverCompactThreshold": 100000
      }
    }
  },
  "models": {
    "gpt": {
      "provider": "openai",
      "model": "gpt-5.4",
      "contextWindowTokens": 128000,
      "maxOutputTokens": 8192
    }
  },
  "defaultModel": "gpt",
  "apps": {
    "maybecode": {
      "autoCompaction": {
        "mode": "provider-native"
      }
    }
  }
}
```

## Instructions

MaybeCode uses its built-in system prompt unless `apps.maybecode` configures an
instruction directory:

```json
{
  "apps": {
    "maybecode": {
      "instructionsDirectory": "instructions/maybecode"
    }
  }
}
```

Relative paths are resolved from the directory containing `config.json`; `~`
resolves to the user home directory. The configured directory must contain a
non-empty UTF-8 `system.md`. It completely replaces the built-in system prompt.
Project instructions are discovered from the nearest ancestor containing a
`.git` file or directory through the application's workspace. Without a project
marker, only the workspace directory is searched. Each directory contributes
the first nonempty document from `AGENTS.override.md`, then `AGENTS.md`.
Documents are appended in parent-to-child order, with each absolute source
path; deeper-directory rules take priority when project rules conflict.
Multiple documents also include their directory scope. Sibling directories,
descendants of the workspace, and ancestors above the project root are excluded
from discovery.

Each file has a 32 KiB limit, and the combined project document bodies,
including separating blank lines, share a 32 KiB limit. Invalid UTF-8, unsafe
linked files, and oversized content cause loading to fail. Project discovery
does not expand the coding tools' workspace access or permissions.
The complete rule chain is refreshed when the application opens, when user
input is accepted (including steering input), and before each Run. The selected
base system prompt remains fixed for that application.

Instruction sources are assembled in this order: base prompt (`-100`), current
environment (`-80`), project rules (`-60`), tool guidance (`-40`), Skills (`0`),
delegation (`20`), active Goal (`40`), and context continuity (`60`). Sources at
the same order use plugin composition and registration order. Plugins decide
whether their current capability requires guidance and return empty content
when it does not apply. Tool descriptions and schemas are sent as tool
definitions alongside the messages.

The current environment identifies the absolute workspace, operating system,
actual shell and its syntax, Agent role, Session origin, and current permission
mode. Shell names appear once in this section. Historical branches identify
their source Session when available. Children receive their own role and parent
task identity. Skills initially contribute metadata and add the instruction body
after activation. Delegation guidance applies only while its tool is available;
Goal guidance applies only to an active Goal. Its short continuation reminder
occupies the final message position. Context continuity guidance applies to
history-reference mode.

Changed instruction sources invalidate previous token measurements. On reopen,
MaybeCode estimates the current Context until the provider reports new usage.

Use `/instructions` to inspect the active sources and effective instructions.
See the [instruction composition guide](../../docs/en/guides/maybecode-instructions.md)
or its [Chinese version](../../docs/zh-CN/guides/maybecode-instructions.md).

Programmatic callers can pass a `ContextFactory` to
`openConfiguredMaybeCode`. When omitted, MaybeCode uses
`InMemoryContextFactory` from `@sortedyuan/may/context`. Factories return the Core context
and may also return a `ContextController` for application-level inspection.

## Commands

MaybeCode discovers Agent Skills and loads instructions/resources on demand.
`/skills` lists them, `/skills show <name>` previews them, and
`/skills use <name> [task]` activates and optionally submits a task. Both UIs
support name completion. Activation survives compaction/resume and never grants
script permissions. See [Agent Skills](../../docs/en/guides/skills.md).

Set `apps.maybecode.runBudget` to bound each Run's duration, steps, model/tool
calls, observed tokens and estimated cost. See [Run budgets](../../docs/en/guides/run-budgets.md).

Interrupted tools with unknown outcomes block further runs. `/recovery` lists
their original input; `/recovery resolve <id> <verified finding>` records the
result of checking external effects. No tool is replayed by recovery. See
[Crash recovery](../../docs/en/guides/recovery.md).

The retained TUI and Web history display saved recovery findings as user messages.
Web history search and full-field reads include their complete text. Both views
preserve denied, not-started, and unknown tool outcomes and interrupted partial
assistant replies. Web commands validate current execution and Session ownership
independently from presentation reads such as workspace details and fork points.

In an interactive terminal, suggestions are shown as the first input line is
edited. For example, `/re` shows `/resume` and `/retry`; `/compact ` offers
`history-reference` and `provider-native`; `/resume ` filters known session IDs;
and `/model `
filters configured model-profile names. `/effort ` filters the active model's
discovered reasoning levels. Suggestions also participate in input:
`Enter` executes the first displayed candidate,
while `Tab` completes the longest unambiguous prefix without executing it. A
single candidate is completed in full. For example, candidates `/commanda` and
`/commandb` complete `/comm` to `/command`. Approval prompts and multiline
continuation lines do not show command suggestions.

- `/new` creates a session.
- `/resume` opens the interactive session picker; `/resume <id>` switches
  directly without opening it.
- `/model` opens the configured model-profile picker. `/model <prefix>` switches
  to the first profile whose name starts with the prefix, in configuration
  order. Switching rebuilds the model runtime while preserving the active
  session and its durable context. `/model <prefix> --default` also persists
  the selected profile as the configuration's `defaultModel`.
- `/effort` opens the active model's reasoning-effort picker. `/effort <prefix>`
  selects the first matching supported level, while `/effort default` clears
  the runtime override. Changing effort rebuilds the model runtime but keeps the
  active session and durable context. When reliable capability metadata is not
  available, MaybeCode reports the capability as unknown instead of guessing.
- `/retry` continues the latest failed run without adding another user message
  or replaying already completed tools.
- `/instructions` shows active instruction sources and content.
- `/status` shows the active provider/model, session, workspace, and compact
  context usage.
- `/context` shows message counts, size, measured usage, and window remaining.
- `/compact` prunes eligible old tool results, summarizes older turns, and
  retains the recent tail.
- `/compact history-reference` keeps the current request and fresh saved work
  notes; older details remain available through history tools.
- `/mcp` shows configured MCP server states, discovered tools, errors, and
  retained stderr diagnostics.
- `/help` shows commands.
- `/quit` exits.
- `Ctrl+C` cancels an active run or summary and exits while idle.

The `/resume` picker has its own shortcut context:

- `Up`/`Down`, `PageUp`/`PageDown`, and `Home`/`End` move the selection.
- `Enter` resumes the selected session without automatically prompting the
  model.
- `/` enters search mode. It matches the current workspace's session ID,
  title, and latest message preview with a case-insensitive substring search;
  it does not scan the complete JSONL history. `Enter` finishes and `Esc`
  closes search mode and clears the filter.
- `Space` toggles metadata and message preview.
- `R` renames the selected session.
- `D` opens a deletion confirmation; `Y` deletes and `N` or `Esc` cancels.
- `Esc` closes the picker and `Ctrl+C` is an emergency close.

The active session cannot be deleted. Deleting another session removes both
its workspace-catalog entry and its durable JSONL history.

The `/model` and retained `/effort` pickers use the same list navigation keys (`Up`/`Down`,
`PageUp`/`PageDown`, `Home`/`End`, `Enter`, and `Esc`). At the command line,
`Tab` only completes: one candidate completes fully, multiple candidates
complete their longest common prefix, and no additional common prefix leaves
the input unchanged.

The `/model` picker marks the active and default profiles separately. Press
`D` to make the selected profile the default without switching the active
model; the picker remains open with the updated marker. In the non-screen
fallback picker, enter `d <number-or-name>`. The change is atomically written
to the configuration file that was actually loaded, including a custom
`--config` path, and applies to future launches that omit `--model`.

The retained editor keeps submitted prompts and commands in bounded in-process
history. At the first or last logical line, `Up`/`Down` navigates that history;
inside multiline input it moves between lines. `Ctrl+W`, `Ctrl+Backspace`, or
`Alt+Backspace` deletes the previous word, and modified Left/Right moves by
word. `Ctrl+J` inserts a newline; `Enter` submits the input.
Bracketed multiline paste is inserted as text and cannot accidentally execute
embedded lines one at a time.

The retained header displays the effective effort beside the active model name
and refreshes it after `/model` or `/effort`. Unknown capability metadata is
shown explicitly as `effort: unknown`.

End an input line with a single backslash to continue composing on the next
line. Interactive input is kept in an in-process history, while approval
answers are excluded. Asynchronous session, model, tool, and approval output
temporarily clears and then redraws the active prompt so partially typed input
is preserved. Input history is not persisted to disk.

Before the first model response, `/context` uses a provider-independent
`UTF-8 bytes / 4` estimate. When the provider reports input usage, it combines
that measured request prefix with an estimate for messages added afterward.
This is intended for context pressure management, not exact billing. It also
shows the input budget and compaction threshold. A custom context without a
controller reports that inspection is unsupported.

`/compact` first keeps the four newest tool results and replaces older results
of at least 2 KiB with short placeholders. It then makes a separate, tool-free
request to the active model to summarize all but the two most recent user
turns. Both phases are applied atomically as `prune+summary-tail`; a cancelled
or failed summary is not persisted. The original session events remain in
JSONL, while subsequent model requests and resumed sessions use the compacted
view. Programmatic callers can inject `contextSummarizer` or replace the
default with their own `ContextCompactionStrategy`.

`/compact history-reference` is the explicit stronger alternative: it requires
fresh `context_notes` and retains the latest user request, saved notes, and host
instructions, rather than the current turn's entire tool transcript. Original
events remain in Session history. It can therefore release space within one
long user task. Without valid, fresh notes or enough space for the replacement,
it fails without removing the existing view.

`/compact provider-native` invokes only the active model's native compactor,
without pruning or summarization. Unsupported models report an error. Manual
commands do not change the configured automatic mode; `/compact` continues to
use prune-and-summary by default.

Before each model request, MaybeCode automatically checks context pressure
when the model has a configured context-window limit. By default, the trigger
ratio is 90%, bounded by the window after the configured output reserve. It
uses `apps.maybecode.autoCompaction.mode` to select one independent mode:

- `prune-summary` (default): try `prune-old-tool-results`, then `summary-tail`
  only if pressure remains. It never automatically resets history or calls a
  native compactor.
- `history-reference`: use work notes and history retrieval; no summary call.
  The model can request a reset with `new_context` before the threshold.
- `provider-native`: run only the model's native compactor; selecting this mode
  requires native support from the active model.

Modes do not fall back to one another. If the selected mode cannot reduce
context below the threshold, the run fails with a compaction exhaustion error.
Each changed view is persisted as `context.compacted` before the model request
and is restored on resume, including a summary that is still above threshold.
Programmatic callers select `autoCompactionMode`; an explicit
`autoCompactionStrategies` array overrides it, and an empty array disables
automatic compaction.

### History-reference work memory

In `history-reference` automatic mode, the model receives guidance to manage
long tasks proactively. `get_context_remaining` reports approximate usage,
window capacity, and remaining space before reset when the model asks; it is
not a per-request usage broadcast. A system-message warning is inserted once
per window when usage reaches 80% of the configured compaction threshold.
The threshold itself remains the hard boundary (90% of the model window by
default, subject to reserves); a large response may skip the warning range.

`context_notes` reads or replaces one session-local work note, up to 12 KiB of
serialized UTF-8 JSON. A save requires nonempty `goal`, `constraints`, `progress`,
and `nextSteps`; optional `historyRefs` contains up to 20 existing event sequence
numbers. Notes are persisted as Session state and survive resume, model changes,
and compaction; a new Session has separate notes. This is not a general file
notebook. The host checks that notes postdate the previous history reset and
cover the latest user input, non-memory tool outcomes, and recovery changes.
These checks establish freshness, not the semantic accuracy of model-written notes.

The model saves notes in a single-tool step after other tools finish, then calls
`new_context` in another single-tool step. Reset happens at the next model
snapshot, after tool outcomes have been persisted. It retains other system
messages, the latest user request and the note, but removes old handoffs,
capacity reminders, assistant messages, and tool results. Missing, stale, or
oversized notes stop the reset; there is no summary/native fallback. The built-in
controller restores the old view if checkpoint persistence fails. Unresolved
tool recovery also blocks reset. A custom context must support deferred
compaction and rollback to use this mode. A notes write failure stops the Run;
repair storage and reopen the session before continuing.

`get_context_remaining` and `context_notes` are also available in other modes,
so notes can be prepared for manual `/compact history-reference`. Only automatic
history-reference mode exposes `new_context` and adds proactive guidance/warnings.
Explicit custom strategy arrays keep their existing caller-defined behavior.

The `read`, `glob`, and `grep` tools run without approval. `shell`, `edit`, `write`,
and `fetch` require an allow-once, allow-for-session, or deny decision.
The read-only `session_history` tool also runs without approval and returns
bounded pages of durable events from only the active session.
Allow-for-session grants currently last for the running MaybeCode process and
are not restored after restart.

Before `edit` and `write` execute, MaybeCode shows a bounded unified diff. After
execution it reports the file, whether it was created or updated, and the
numbers of added and deleted lines. A preview is still shown when a previous
allow-for-session grant skips the approval prompt. Preview metadata is stored
as a versioned Session presentation event, so the same diff remains available
after `/resume`; older histories without this event continue to load normally.

Session event logs and the workspace catalog are stored under
`~/.may/maybecode`. They are plaintext and currently require a single active
writer per session.

## Tests

The regular suite is offline:

```sh
pnpm --filter @sortedyuan/maybecode test
```

The opt-in DeepSeek test reads `~/.may/config.json`, performs a real tool call,
reopens the saved session, and sends a follow-up:

```sh
pnpm test:integration:maybecode
```

The persistent permission integration check is opt-in. After `pnpm build`, set
`MAYBECODE_PERSISTENT_RULES_LIVE=1` and optionally
`MAY_LIVE_MODEL=<configured-profile>`, then run
`node --test apps/maybecode/test/integration/persistent-rules.test.mjs`.
It uses the current user configuration and actual provider to write one isolated
file twice, closing and reopening the Session between writes. It verifies one
persistent approval, automatic reuse, durable rule evidence and model Context
separation. Each Run allows at most three model calls and 45 seconds; retries,
Git, MCP, Skills, Goals and subagents are disabled. Evidence remains under the
ignored `review/persistent-rules` directory. Without the flag the test skips.

MCP tool catalogs now update at Run boundaries. `/mcp refresh [server-id]`
refetches metadata; `/mcp reconnect <server-id>` recovers a configured endpoint
without replaying tool calls (including after OAuth login). `/mcp` reports catalog
revision/staleness and notification coverage. `/mcp read`, `template`, `prompt`
and `complete` preview data; `attach` and `use-prompt` explicitly submit user-level
content; `watch`/`unwatch` manage notification-only subscriptions. See the bilingual
[MCP guide](../../docs/en/guides/mcp.md).

The terminal UI supports modern MCP form/URL elicitation, with
explicit review/send, decline/cancel, and manual URL navigation/resume. Answers
are not command history. Library hosts must opt in with `mcpInteractions: true`
and consume the controller interaction events; no UI means no advertised
elicitation. Unscoped legacy requests decline; `host.legacyRequests: "isolated"` enables
per-operation compatibility. `host.roots` and `host.sampling` enable reviewed root
sharing and isolated, bounded sampling (including remote tool proposals, never
execution of host tools). All three options default off.

Opt-in `tasks: true` adds modern long-running MCP jobs with a separate encrypted
`<dataDirectory>/mcp-tasks` journal. `/mcp tasks`, `task-get`, `task-wait`,
`task-update`, `task-retry-input`, `task-cancel` and `task-forget` are explicit
Session-bound controls; `task-attach` alone submits a completed result to a new Run.
Stopping local waiting is not remote cancellation. No automatic replay after
restart. See the bilingual [Tasks guide](../../docs/en/guides/mcp-tasks.md).

`/mcp apps` explicitly reports unsupported HTML in the terminal UI. App-only
tools are hidden even without a graphical Host; model-visible text fallback remains.
Optional custom graphical integration: [Apps guide](../../docs/en/guides/mcp-apps.md).

The Web model panel shows field capabilities, values, sources and discovery
diagnostics, with an explicit refresh action. The active Session diagnostic
panel reads optional observability services. Built-in models validate supported
request fields and configured structured output before sending inference. See
[model and telemetry integration](../../docs/en/guides/model-telemetry-integration.md)
or [简体中文](../../docs/zh-CN/guides/model-telemetry-integration.md).

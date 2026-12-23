# Use MaybeCode

**English** | [简体中文](../../zh-CN/guides/maybecode.md)

Use MaybeCode to work with a coding Agent in a terminal or browser. Prepare the
repository with [the development guide](repository-development.md). First-run setup
creates a provider and model profile; additional settings are described in
[the configuration reference](../reference/configuration.md).
The application uses the selected model's API and operates in its starting directory.

Applications that provide custom tools through `MaybeCodeApplicationOptions.runtime.tools`
register those tools in the application catalog. Runtime instructions use the same
catalog to describe the current environment.

## Configure web search

Enable server search with provider or model `options.webSearch: {}`; Zhipu
requires `{ "searchEngine": "search_std" }`. Supported fields and adapter
restrictions are in [configuration](../reference/configuration.md#server-search).
This configuration authorizes server execution, including Anthropic code
execution when selected by `allowedCallers` or the search version's defaults.
`/model` displays the active search mode.

For host search, set `apps.maybecode.webSearch.hostTool` to
`{ "backend": "deepseek", "provider": "deepseek" }`, referencing a configured
provider with credentials. Supported backends are `deepseek`, `zhipu` (requires
`searchEngine`), and `kimi-formula`. At Run start, server search takes priority;
otherwise MaybeCode supplies the host tool. Formula tools require `kimi-chat`.
Host search requests approval and records usage. Set
`apps.maybecode.webSearch: false` to disable search; models that always search
then fail selection.

## Configure language servers

Set `apps.maybecode.lsp.servers` to `{ "typescript": {}, "python": {} }` to
authorize those server processes. Install the corresponding programs in the
project or on PATH before using a tool:

```sh
npm install -g typescript-language-server typescript
npm install -g pyright
rustup component add rust-analyzer rust-src
go install golang.org/x/tools/gopls@latest
```

Select only the commands for the configured `typescript`, `python`, `rust`, or
`go` presets. May requires Node.js 22.16.0 or later; check the installed
language server's own runtime requirements. Servers start on first use.
Container execution requires the server commands, runtimes, and cached project
dependencies in the image or workspace. See [LSP tools](../../../packages/tools/lsp/README.md).

`/lsp` shows resolved commands, state, progress, recent errors, and stderr.
`/lsp restart <id>` stops the server and clears repeated-exit failure; the next
request starts it again.
Omitting `lsp` or setting it to `false` disables its tools. Configured servers
provide diagnostics, definition, references, hover, document symbols, workspace
symbols, implementation, code actions, call hierarchy, formatting preview, and rename.
Positions use one-based lines and UTF-16 columns, or an exact symbol with an optional
occurrence. References and rename include textual completeness warnings when cold server
indexing misses workspace matches. Rename approval displays all changed files; changes
after approval planning cause a conflict before writing.

Edit and write return diagnostics by default; `lsp.editDiagnostics: false`
disables that feedback. When a shorter `inlineDiagnosticsMs` window is configured,
edit feedback can return `pending` immediately while diagnostics finish in the background
with staleness and deduplication tracking (`takeDeferredDiagnostics`). Only `complete`
with no items confirms no reported problems for the current version. `pending` awaits
diagnostics, `unknown` has unversioned diagnostics, and `unavailable` reports a feedback
error after the file write succeeded. `lsp_diagnostics` requests updated results. Sub-Agent
roles can select registered `lsp_*` and host `web_search` factories; team worktrees
have independent execution environments and language-server managers.

## Start the application

For the `anthropic-messages` adapter, MaybeCode defaults `promptCaching` to
`{ "ttl": "5m", "cacheInstructions": true }`. Set provider or model `options.promptCaching`
to `false` to disable it. Five-minute writes cost 1.25x base input price, one-hour writes 2x,
and reads normally 0.1x. Minimum cacheable length depends on the model; see
[configuration](../reference/configuration.md). Compatible endpoints that reject `cache_control` require disabling it.

MaybeCode requires Node.js 22.16.0 or newer.

From the May repository root, run:

```bash
pnpm maybecode
```

This package script builds before starting. Use `--ui inline` to keep settled
conversation blocks in the terminal's native scrollback buffer instead of the
alternate screen. For a browser interface, follow the
[Web UI procedure](web-ui.md#start-a-standalone-maybecode-web-host) to generate
`MAYBECODE_CONTROL_TOKEN` and start `pnpm maybecode --ui web`.
Check the displayed workspace and model before submitting a task.

For noninteractive scripts and CI workflows, use `maybecode run [options] [prompt]`
or `-p` / `--print <prompt>`. Both accept piped stdin (or `-p -`), `--format text|json`
(JSONL event stream), `--worktree [name]` (detached Git worktree), `--max-steps`,
`--continue` / `--resume`, and `--yolo`. Without `--yolo`, an unapproved tool request
fails with exit code `1` instead of waiting for interactive input. For IDE and editor
integration over stdio JSON-RPC, run `maybecode acp`; protocol output stays strictly
on `stdout` while console logs are redirected to `stderr`, supporting session lifecycle,
`build`/`plan` modes, and `_session/steering`.

## Preserve work during a long Run

For an editor session that needs more than 32 steps per Run, use
`maybecode acp --max-steps 64`. Check [Run budgets](run-budgets.md) for
tighter limits. Ask the Agent to write a usable version to the requested
paths early and run the task's checks against those files.

With budget awareness on, the main Agent must return text on its last model
request. Use `/delegations` to inspect the shared budget and distinguish a
child's `partial` report from a `limited` stop. See
[staged delegation](subagent-delegation.md) to enable early wake-ups and
continue a verified partial result within the same request.

With the default writable tools and policy, the Agent can use `delivery` to
protect a working version before experimenting. Plan mode blocks this tool.

1. Call `save` with `paths` and an optional `note` describing the checks. Keep
   the returned `id`. Use `list` to find it again.
2. Call `verify` with that `id` and the same ordered paths. Inspect `changed`
   and the files before allowing a restore. This compares contents only.
3. To replace those files, call `restore` with the same arguments and the
   `current` digest from verification. A changed digest blocks the restore.
   Check the files if rollback reports an error, then rerun the task's checks.

The tool keeps the six most recent snapshots in memory, each with up to
16 UTF-8 text files totaling 2 MiB. Closing the tool loses the snapshots.
Keep the best version on disk. The Agent decides which version to keep.

Only `restore` prepares a Git checkpoint when Git management is enabled.
It checks contents again just before replacing each file. Pause external
writers during recovery. They do not share the workspace locks, and a
multi-file restore can fail partway through. Existing files retain their
permissions. On POSIX, recreated files use owner-only permissions. Reapply
any required executable bits after inspecting the restored content.

## First-run setup

When `~/.may/config.json` is missing, an interactive terminal opens an English
setup wizard. Both standard input and standard output must be terminals.
`--config <path>` asks for confirmation before creating that file. Existing
files with read, JSON, or validation errors report the error and stop.

1. Confirm the displayed configuration path.
2. Select a provider, or choose **Custom compatible service** and its API protocol.
   Enter the base URL; the prompt explains which request path the adapter appends.
3. Select an environment variable available in the current process, or enter an
   API key through the hidden input. Direct API keys are stored as plain text in
   the configuration; environment-variable references store only the variable name.
4. Enter the model ID and profile name. With `--model`, use that profile name.
   Advanced settings accept token limits and the listed adapter options as JSON.
   Enter keeps a displayed value; `:clear` removes an advanced setting.
5. Run the optional connection check. It sends **Reply with OK.** using the actual
   adapter, has a 30-second timeout, and may incur API charges. It contains no
   workspace files or conversation history. Failures retain your input for editing
   and retrying. Skipping displays **Connection: Not verified**.
6. Review the settings and select **Save and start**. The configuration becomes
   available as one complete file, then normal startup reads it and opens the
   selected interface. The new profile becomes `defaultModel`.

After the opening confirmation, every question supports returning to the previous
question: press Esc in menus, text inputs, or password inputs. Menus also offer
**Back**. Completed values remain available when revisiting a question.
The wizard uses one terminal screen throughout setup. `Ctrl+C` cancels setup with exit code 130.
Menus use Up/Down and Enter; Esc cancels setup on the opening confirmation. Password input displays no
characters and is excluded from input history.
Input stays in memory until saving. Cancellation leaves the configuration absent.
Saving creates parent directories and coordinates with other configuration users.
If another process creates the file first, setup stops without replacing it.
Storage must support hard links for publishing the complete file. A later
application startup error preserves the saved configuration.

The same terminal wizard serves retained and Web modes. Web mode checks
`MAYBECODE_CONTROL_TOKEN` before setup. Workspace, resume, permission, and port
arguments continue into normal startup. Noninteractive startup with missing
configuration exits with instructions and code 1. Help, MCP, and team commands
keep their own startup behavior.

The CLI loads the selected command and UI implementation on demand. Image codecs
load when an image needs processing; `/web` loads the Web server and browser
assets when opened. Startup opens the Session and discovers the repository.
Git initialization and checkpoint preparation occur immediately before the first
approved tool that may modify workspace files. Read-only requests create no checkpoint.
A workspace without a Git version displays “Git 尚未准备”.

The file changes viewer shows an empty result for a read-only run with no checkpoint,
or for a Session that has only executed read-only requests. These results are available
in the Web UI and through `/changes run <run-id>` or `/changes session`. Comparing the
current workspace requires a Git commit as the starting version.

Each launch creates a new Session by default. On normal exit, MaybeCode deletes
Sessions created during that launch that have no submitted messages, queued
messages, Runs, or goals. These Sessions no longer appear in `/resume` after restarting.
Unsubmitted editor drafts do not retain a Session. Resumed Sessions and Sessions
created through `/fork` are preserved.

Git management is enabled by default. It can initialize a project repository and
create checkpoints. Configure `apps.maybecode.git` and any required commit approval
before working in a project; see [Git configuration](../reference/configuration.md#maybecode-project-git-management).

## Run the local MaybeCode build from PowerShell

To use the local build in another project's directory, add this line to
`$PROFILE.CurrentUserAllHosts`, replacing the checkout path. PowerShell 7 and
Windows PowerShell have separate profiles.

```powershell
. 'E:\code\May\scripts\maybecode-powershell.ps1'
```

Open a new terminal or run `. $PROFILE.CurrentUserAllHosts`. Build the checkout,
then enter the project:

```powershell
pnpm --dir E:\code\May build
Set-Location E:\code\your-project
pnpm maybecode
```

The function starts `apps/maybecode/dist/bin.js`, preserves the working directory,
and forwards options such as `--continue`, `--config`, and `--ui web`. Restart after
rebuilding. A missing entry reports the required build command. Other pnpm commands
use `pnpm.cmd`; `pnpm run maybecode` in the checkout uses the package script.
Terminals started with `-NoProfile` must load the script explicitly.

An installed package supplies the standalone `maybecode` command. To remove an
existing global development installation, use `pnpm remove --global @sortedyuan/maybecode`.

## Control tool approval

Default coding tools are `read`, `glob`, `grep`, `shell`, `edit`, `write`, and
`fetch`. Use `glob` for file names and `grep` for file contents; both respect
`.gitignore` and have bounded output and runtime. Read-only sets contain `read`,
`glob`, and `grep`. `fetch` reads HTTP/HTTPS text and converts HTML to readable
text. It sends no host credentials or cookies. Public addresses are allowed by
default; `apps.maybecode.fetch.allowedOrigins` restricts access to listed origins
and can explicitly allow a local service. Every redirect is checked again.
Network access has its own approval category and requires approval in default mode.

Default mode requests approval before commands or file changes. `--yolo` enables
automatic tool approval; `--no-yolo` overrides a configured YOLO default.
Pause or cancel active work before changing mode with `/yolo on` or `/yolo off`.
`/yolo` also enables it, and `/yolo status` reports the state.

The terminal and Web UI display **YOLO · Auto-approve** while enabled. Web UI also
provides a **Permissions** selector. Explicit policy denials remain effective.
See [permission mode](../reference/configuration.md#maybecode-permission-mode) for
scope, restart behavior, persistent rules, and independent team authorization.

## Configure execution isolation

`apps.maybecode.execution` defaults to `{ "mode": "host" }`. Host commands use
the launching account's permissions and environment. Container mode requires
Docker Desktop or a compatible running Docker runtime. Pull the image before startup:

```bash
docker pull nixery.dev/shell/git/ripgrep/util-linux
```

The image must provide `bash`, `git`, `rg`, and `setsid`. Set image and resource
limits using [configuration](../reference/configuration.md). Startup fails when
Docker, the image, or required programs are unavailable.

The application owns a long-running container. Shell, search, and delegated tools
use its execution environment; team checks inherit the execution configuration.
The workspace is mounted at `/workspace`; command working directories are translated
from host paths. File tools access the same files through host workspace checks.
The container uses a non-root user, a read-only root, temporary storage, no network,
memory and CPU limits, and reduced privileges. Home directories, credentials, and
the Docker socket are excluded from mounts. Cancellation waits for command termination;
application close waits for execution cleanup and container removal.

MCP servers remain on the host. `fetch` uses its separate host network policy and
approval category.

## Send input during MaybeCode execution

Ordinary input cancels the current operation, waits for cancellation, and starts
the new request in the same Session. `/steer <message>` waits for the current Step,
including tools and approvals, before delivering additional input. `/queue <message>`
adds a non-destructive follow-up message that starts automatically in FIFO order after
the active Run settles cleanly (`/queue list` and `/queue clear` inspect or clear
pending follow-ups). Messages are saved and delivered in received order. Idle steering
starts a Run; input remaining after completion or a host yield starts after the active
operation finishes.

`/mode [build|plan]` and `/plan [on|off|show|exit]` switch the Session between
implementation and planning modes. In `plan` mode, workspace writes are restricted to
the Session's plan file (`.may/plans/<sessionId>.md`) while read-only tools remain
available. `/btw <question>` answers a side question against the current Session context
without mutating conversation history. Project and user Markdown templates under
`<workspace>/.may/commands/**/*.md` and `~/.may/commands/**/*.md` register custom slash
commands (subdirectories map to `dir:name`, supporting `$ARGUMENTS`, `$1`–`$9`, and
workspace-confined `@path` file inlining). `/export [markdown|json] [--sanitize] [path]`
exports the Session transcript atomically; `--sanitize` replaces message text and tool
payloads with hashed redaction markers while preserving structure.

`/stop` and the Web cancel control cancel active work, pending steering, and queued
follow-up input. `Ctrl+C` without a text selection does the same in a terminal.
Cancelled steering remains in history and requires a new submission to execute. The
retained TUI and Web UI provide these controls.

## Browse MaybeCode conversations

The retained TUI and Web history display saved recovery findings as user messages.
Web search and full-field reads include their complete text. Both views preserve
denied, not-started, and unknown tool outcomes; partial replies remain interrupted
when their Run ends before completion.

The default retained TUI supports mouse-wheel scrolling in terminals with xterm
mouse reporting. Each event scrolls three rows and preserves the draft and focus.
Scrolling up preserves the reading position; returning to the bottom follows new output.

`Ctrl+J` inserts a newline in the retained input editor; `Enter` submits the input.
Up/Down in the input editor selects input history. Press Tab to focus the conversation,
then use Up/Down, PageUp/PageDown, Home, or End to browse.

Press `Ctrl+G`, then `R` to show the beginning of the current turn's completed final
reply. The draft and focus remain unchanged, and the reading position stays until
manual scrolling. This works for restored Sessions and long replies. Before a final
reply completes, the status displays **No final reply yet**.

Drag to select text. `Ctrl+C` copies a selection; without a selection it interrupts
work or exits an idle interface. The input editor supports `Ctrl+A`, `Ctrl+X`, and
`Ctrl+V`, and Shift+arrows or Shift+Home/End extend selection. Home/End move to logical
line boundaries. Typing or pasting replaces selected text. Dragging at a viewport
edge scrolls while selecting. Copies preserve indentation and line breaks.

`Ctrl+G D` toggles tool details; `Ctrl+G T` toggles reasoning. Consecutive read-only
exploration tool calls (`read`, `glob`, `grep`, `fetch`, `web_search`) collapse into an
expandable summary group while pending approvals, failed tools, and interactive questions
stay visible outside collapsed groups. Code blocks, file previews, and diffs render with
syntax highlighting and intra-line diff emphasis; streaming Markdown holds back partial
trailing markers to reduce flicker. `/theme [dark|light]` switches between dark and light
terminal themes, and the status bar displays workspace/branch state, context token usage,
and an activity spinner.

The retained input editor folds large pastes (`>= 3` lines or `> 150` characters) into
atomic `[Pasted ~N lines]` chips (pasting the identical text again expands it inline),
provides fuzzy `@path#start-end` file mention completion, turns pasted local image paths
into removable multimodal attachment chips, and highlights `!` / `!!` shell prefixes.
The leader sequence waits without a deadline and preserves reading position. Escape,
focus changes, mouse navigation, or a dialog ends the sequence. `MAY_TUI_LEADER` sets
one modified leader key; avoid conflicts with editor and terminal shortcuts.

`MAY_CLIPBOARD` accepts `auto` (local system clipboard), `system`, `osc52`, or
`disabled`. Over SSH, select `osc52`, allow terminal clipboard writes, and use
terminal paste. OSC 52 cannot confirm terminal acceptance.

## Find advanced tasks

- [Inspect instructions](maybecode-instructions.md) with `/instructions`.
- [Fork a Session or inspect changes](git-workspaces.md).
- [Resolve interrupted tool outcomes](recovery.md).
- [Configure subagents](subagent-delegation.md) or [run a team](maybecode-team.md).
- [Choose Context behavior](../concepts/context-and-history.md) and
  [set Run budgets](run-budgets.md).

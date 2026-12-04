# `@sortedyuan/coding-tools`

Basic filesystem and shell tools for May coding agents:

- `read`: read a bounded range from a UTF-8 text file
- `shell`: run a platform-appropriate shell command and capture its output
- `edit`: apply one replacement or an atomic batch of replacements to a file
- `write`: create or overwrite a UTF-8 text file
- `glob`: find file names with ripgrep glob matching
- `grep`: search file contents with ripgrep regex or literal matching
- `fetch`: retrieve HTTP/HTTPS text and convert HTML to readable text

Each tool is created for one workspace. Filesystem tools reject paths and
symbolic links that escape that workspace. Existing hard-linked files are also
rejected by default because a path-only check cannot prove that every link is
inside the workspace. Trusted applications may opt in per tool with
`allowHardLinks: true`.

```ts
import { InMemoryContext, May } from "@sortedyuan/may/core";
import { createCodingTools } from "@sortedyuan/coding-tools";

const tools = createCodingTools({ cwd: process.cwd() });

const may = new May({
  model,
  tools,
  context: new InMemoryContext(),
});
```

`createCodingTools` creates all seven tools; passing them to `May` registers
them for that runtime instance. The package does not maintain a global tool
registry.

Individual factories are also available:

Trusted host policies can reuse `resolveExistingWorkspacePath()` and
`resolveWritableWorkspacePath()` from the package root. Both return the checked
physical `absolute` path and display `relative` path, and enforce the same workspace/link checks as the
file tools. Use these results when deriving persistent file permission ranges.

```ts
import { createEditTool, createReadTool, createShellTool, createWriteTool } from "@sortedyuan/coding-tools";

const read = createReadTool({ cwd: process.cwd(), maxBytes: 2_000_000 });
```

With `offset` or `limit`, `read` can scan files larger than `maxBytes`.
`includeLineNumbers` adds one-based line numbers and `includeFileHash` returns
a `[path#TAG]` anchor for the current file content. Pass that anchor back as
`path` to check for changes. Use `allowDirectories` for sorted directory
listings and `detectImages` for image media type and byte count.

`edit` prefers exact matches, then normalizes selected Unicode punctuation and
whitespace, then checks lines with trailing whitespace ignored. Set `replaceAll`
to permit multiple matches. The `edits` array applies replacements in order and
publishes the result only after all replacements succeed. Approval previews use
the same matching rules.

Register `createDeleteTool`, `createMoveTool`, `createApplyPatchTool`,
`createQuestionTool`, and `createTodoTool` individually. The file tools accept
`WorkspaceFileGuard`. `apply_patch` requires Git on PATH and supports unified
patches for regular UTF-8 files. It validates every hunk in a staging directory
before writing and restores published files if the write sequence fails.
`question` receives an `ask` callback. `todo` owns a per-tool session list or
uses a caller-supplied `ToolTodoStore`.

`shell` preserves the beginning and end of long output. `outputPath` identifies
the directory containing the full raw `stdout` and `stderr` files. The default
artifact directory is `.test-output/shell-output` within the workspace. Set
`outputArtifactDirectory` to retain raw output from every command or
`outputMinimizer: true` to filter common progress messages. Hosts can inspect
literal arguments, redirections, and working-directory changes with
`scanShellCommand`. `denyUnverifiableCommands`, `guardDestructiveGit`, and
`authorizeCommand` reject unverified syntax before the shell launches.

## Change previews

Approval UIs can preview an `edit` or `write` call without performing it:

```ts
import { createToolChangePreview } from "@sortedyuan/coding-tools/change-preview";

const preview = await createToolChangePreview(process.cwd(), "edit", {
  path: "src/index.ts",
  oldText: "before",
  newText: "after",
});
```

The preview validates the workspace boundary and file shape, rejects unsafe
linked files, and returns a bounded unified diff with addition/deletion counts.
`decodeToolChangePreviewPresentation` validates previews restored from durable
session presentation events. The persisted presentation identifier remains
compatible with MaybeCode sessions created before this component was extracted.

## Coding instructions

Applications can compose bounded, strict UTF-8 system, runtime, and
directory-scoped project instruction documents without coupling prompt policy to a
specific agent product:

```ts
import { codingRuntimeInstructions, loadCodingInstructions } from "@sortedyuan/coding-tools/instructions";
import { createShellTool, getShellToolInfo } from "@sortedyuan/coding-tools";

const shell = createShellTool({ cwd: process.cwd() });
const shellInfo = getShellToolInfo(shell);

const instructions = await loadCodingInstructions({
  workspace: process.cwd(),
  defaultSystemInstructions: "You are a coding agent.",
  runtimeInstructions: codingRuntimeInstructions({
    workspace: process.cwd(),
    ...(shellInfo === undefined ? {} : { shell: shellInfo }),
    agentRole: "main agent",
    sessionOrigin: "new session",
    permissionMode: "ask",
  }),
  projectInstructionsFilename: "AGENTS.md",
  projectInstructionsFallbackFilenames: [],
  projectRootMarkers: [".git"],
  sectionLabels: {
    runtime: "Runtime environment",
    project: "Project instructions",
  },
  maxBytes: 32 * 1024,
});
```

An explicit `systemInstructions` value takes precedence over a `system.md`
loaded from `instructionsDirectory`; otherwise the application-provided default
is used.

`workspace` is the application's starting or current directory. Project
discovery walks upward to the nearest directory containing a
`projectRootMarkers` entry; the default is `[".git"]`. Marker files and
directories are both recognized, including a worktree's `.git` file. Without
a marker, or with `projectRootMarkers: []`, only `workspace` is searched.
Discovery then visits each directory from that project root through
`workspace`, without scanning sibling or descendant directories or searching
above the project root.

Each directory contributes at most one nonempty document, selected in this
order: `AGENTS.override.md`, `projectInstructionsFilename` (default
`AGENTS.md`), then `projectInstructionsFallbackFilenames` in their configured
order (default `[]`). Missing and empty candidates are skipped. Parent
documents precede child documents; instructions specify that deeper-directory
rules take priority when project rules conflict. Each selected document is
preceded by `Source: <absolute file path>` in the composed project section.
Multiple documents also include their directory scope. Use
`formatCodingProjectInstructions(projects, label?)` to produce this section
independently. `projectInstructionsFilename: false` disables the entire
project discovery chain, including overrides and fallback files. Set
`projectInstructionsFallbackFilenames` to include files such as `CLAUDE.md`,
`.cursorrules`, or `.github/copilot-instructions.md`. Call
`loadSubdirectoryInstructions(workspace, targetFilePath, options)` to discover
the rules for a particular file, ordered from the workspace root to its parent.

`CodingInstructions.projects` contains all selected documents in parent-to-child
order. `project` retains the document from the closest selected directory for
existing callers. Use `projects` or `effective` to consume the complete rule
chain. The default `maxBytes` is 32 KiB: each instruction document and the
combined project document bodies, including separating blank lines, must fit
that limit. Oversized content raises an error. Strict UTF-8 validation and the
rejection of symbolic links, reparse points, and hard links apply to every
selected instruction file. Loading ancestor instructions does not expand
filesystem-tool workspace boundaries.

`codingRuntimeInstructions` returns runtime text without a Markdown heading.
It resolves the workspace to an absolute path, names the current operating
system, and includes shell metadata and syntax guidance when `shell` is supplied.
The default Agent role is `main agent` and the default Session origin is
`new session`. Applications can provide `sub-agent`, `resumed session`, or
`historical branch`, along with `assignedRole`, `parentTask`, `historicalSource`,
and `permissionMode` when applicable. Historical branches include guidance to
read current files before relying on historical file contents.

`shellRuntimeInstructions` provides syntax guidance for the configured shell.
The tool description provides its execution purpose and host permissions;
the shell name appears in the runtime metadata.
Applications can call these functions again when runtime state or instruction
files change.

`getShellToolInfo` also works with tools captured by `ToolRegistry.snapshot()`.
It returns a copy of the shell metadata. The metadata is kept outside the
model-facing tool definitions.

## Safety boundaries

File sizes, returned line counts, command timeouts, and captured command output
are bounded and configurable. Runtime cancellation is forwarded to filesystem
operations and terminates the spawned command tree.

`shell` uses Windows PowerShell on Windows and Bash on other supported
platforms. Its dynamic tool description and MaybeCode's generated runtime
instructions tell the model which syntax to use. PowerShell is launched
directly with UTF-8 stdout/stderr rather than through `cmd.exe`.

For PowerShell, `exitCode` is `0` when the final command succeeds. If the final
command fails, the latest native process exit code is preserved when it is
nonzero; otherwise the result is `1`. An explicit `exit N` returns `N`. A successful
command after a non-terminating error returns `0`, while the earlier error output
remains in `stderr`.

Pass a `ShellProfile` to select another executable. `createPowerShellProfile`
and `createBashShellProfile` provide the built-in launch conventions.
`createBashTool` remains as a deprecated compatibility factory and now means a
real Bash executable rather than the platform's implicit default shell.

`createReadOnlyTools` returns `read`, `glob`, and `grep`.

## Search and web access

### Host web search

`createWebSearchTool({ backend })` creates a separately registered `web_search`
tool with `workspaceEffect: "read"` and `permissionVersion: backend.id`.
`createDeepSeekSearchBackend({ apiKey, baseURL? })` calls `/v1/tools/search`.
`createZhipuSearchBackend({ apiKey, baseURL?, searchEngine })` calls
`/web_search`; engines are `search_std`, `search_pro`, `search_pro_sogou`, and
`search_pro_quark`. Backend factories also accept `fetch`.

Input is `{ query, count? }`, with 1–128 Unicode characters in a nonblank query.
`maxResults` defaults to 10 (maximum 50); `count` defaults to that limit.
Other defaults are `timeoutMs: 30000`, `maxResponseBytes: 1048576`, and
`maxSummaryChars: 2000`. Output is `{ items, usage }`; items contain `title`,
`url`, `summary`, and optional `siteName` and `published`. Summaries and result
counts are bounded. Oversized responses, HTTP errors, and timeouts fail.
DeepSeek query operators include `site:`, `-site:`, `after:`, `before:`, and
`lang:`. `Tool.usage(output)` reports search requests to Core;
`ToolUsageError` reports usage from failed executions. Uncertain remote outcomes are partial.
Hosts apply their own approval policy before executing these network tools.

### File feedback and shared guards

`createCodingTools`, `createEditTool`, and `createWriteTool` accept
`fileFeedback: WorkspaceFileFeedback`. After a successful write, `record(path,
content)` runs inside the file guard and synchronously returns an optional
ticket. Its `result(signal)` runs after releasing the guard. Tool output then
includes `diagnostics` with `status`, `items`, `truncated`, and optional `reason`
and `receivedAt`. LSP provides this integration through `manager.fileFeedback`.
Only `complete` with an empty list confirms no reported problems for that
document version. `pending`, `unknown`, and `unavailable` describe incomplete,
unversioned, and failed feedback. Feedback failures preserve successful writes;
caller cancellation remains an error.

`WorkspaceFileGuard.runMany(paths, tool, operation)` protects multiple files
together. `WorkspaceFileOperation.tool` includes `lsp_rename`. The root exports
`atomicWriteText`; `/change-preview` exports `createTextChangePreview` for
host-prepared text differences. Use `TOOL_CHANGE_PREVIEW_PRESENTATION_KIND`
and `TOOL_CHANGE_PREVIEW_PRESENTATION_VERSION` when publishing previews.
`decodeToolChangePreviewPresentation` also reads previews from earlier sessions.

### Filesystem search and fetch

`createGlobTool(options)` and `createGrepTool(options)` accept `SearchToolOptions`:
`cwd`, optional `maxResults` (default 1000), `maxOutputBytes` (default 1 MiB),
`timeoutMs` (default 30000), and `execution`. Both use `@vscode/ripgrep`, respect
`.gitignore`, validate workspace paths, and do not follow directory symbolic links.
Cancellation terminates the process and waits for exit. Timeout raises an error;
result and byte limits return `truncated: true`.

`glob` accepts `pattern`, optional `path` and `includeHidden`, and returns
`{ paths, truncated }` with workspace-relative paths. `grep` accepts `pattern`,
optional `path`, `glob`, `literal`, and `caseSensitive`, and returns
`{ matches, truncated }`, where each match contains `file`, one-based `line`, and
`text`. Matching is case-sensitive by default. Both tools have `workspaceEffect: "read"`.

`createFetchTool(options)` accepts `FetchToolOptions`: optional `allowedOrigins`,
`maxBytes` (default 1 MiB), `timeoutMs` (default 30000), and `maxRedirects`
(default 5). Input is `{ url }`; output is `{ url, contentType, text, truncated }`,
with the final URL. HTTP and HTTPS are supported. HTML is converted with
`html-to-text`; text and JSON retain their content. Other content types raise
`FetchToolError`. Requests carry no host credentials or cookies. Byte limits
truncate content, and cancellation or timeout aborts the request.

Without `allowedOrigins`, private, loopback, link-local, and reserved addresses
are rejected. Connections use the checked DNS address and every redirect is
checked again. Supplying `allowedOrigins` restricts access to those origins and
can explicitly allow local services. The tool leaves `workspaceEffect` unset;
hosts should apply a separate network permission policy.

## Execution environments

`openCodingExecutionEnvironment({ workspace, isolation, cacheDirectory?, signal? })` opens a
`CodingExecutionEnvironment` with `workspace`, `isolation`, `spawn`, and async
`close()`. Pass it as `execution` to shell, search, or coding-tool factories.
Pass its `isolation` as `execution` to `codingRuntimeInstructions` to describe
the container's Linux paths and network settings to the model.
The host owns the environment and must await `close()` after all tools finish.
`CodingExecutionIsolation` is `{ mode: "host" }` or
`{ mode: "container", image, network: "none", memoryBytes, cpuCount }`.

Host mode retains host permissions and environment. Container mode requires
Docker Desktop or a compatible running Docker runtime and a pre-pulled image
providing `bash`, `git`, `rg`, and `setsid`:

```bash
docker pull nixery.dev/shell/git/ripgrep/util-linux
```

The workspace is mounted at `/workspace`, with working
directory translation for Windows and Unix paths. File tools access the same
files through host path checks. The container uses the Unix host UID:GID or
`1000:1000` on Windows, a read-only root, temporary storage, no network, memory
and CPU limits, removed capabilities, and no privilege escalation. Home,
credentials, and Docker socket mounts are excluded. Missing Docker, images, or
required programs cause startup errors. Cancellation waits for command shutdown;
`close()` waits for processes and container removal. Host `fetch` and MCP services
use their own network and permission boundaries.

`cacheDirectory` adds a writable host cache, mounted at `/may-cache` in
containers. `cachePath` gives the path seen by child processes, or `undefined`
when no cache was supplied. `toEnvironmentPath` and `toHostPath` map workspace
paths; reverse mapping returns `undefined` outside the workspace.
`spawn` accepts `stdin: "pipe"` for interactive stdio protocols; the default
`"cancel"` reserves stdin for process cancellation. Both modes terminate the
process group on cancellation. On macOS and Linux, host `close()` waits for
each process group it terminated to disappear. Close language-server managers before closing
their environment. LSP container images need server commands and runtimes,
plus cached Go/Cargo dependencies and Rust sources. The environment sets
cache-based `HOME`, `XDG_CACHE_HOME`, and `GOCACHE`, and uses
`GOFLAGS=-mod=readonly`, `GOPROXY=off`, and `CARGO_NET_OFFLINE=true`.

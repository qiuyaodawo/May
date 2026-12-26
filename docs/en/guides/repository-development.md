# Develop and verify the repository

**English** | [简体中文](../../zh-CN/guides/repository-development.md)

Use this guide when changing May source, documentation, or workspace dependencies.
Run commands from the repository root with Node.js 22.16.0 or newer and the pnpm
version declared in `package.json` (currently 12.4.2). Node.js 24 is recommended
in `.node-version`; the offline suite uses `node:sqlite` backup APIs.

## Install and build

```bash
pnpm install --frozen-lockfile
pnpm build
```

Installation uses the locked dependency versions and needs registry access for
packages missing from the local store. When intentionally changing dependencies,
use `pnpm install` and review the resulting lockfile changes.

The root build type-checks and compiles the workspace, bundles the MaybeCode
CLI with esbuild, and writes each application's composed configuration schema to
`apps/<application>/dist/<application>-config.schema.json`. `pnpm --filter @sortedyuan/maybecode build` also creates this CLI bundle.
Keep `dist/bin.js` and its `dist/cli/` chunks together. The package's library
exports continue to use the TypeScript-generated modules. CLI commands load their
implementation when selected; image codecs and Web server assets load when used.

## Choose the relevant checks

- After building, `pnpm api:check` validates public exports against
  `scripts/api-stability.json`, declaration tags and `api/` reports. Run
  `pnpm api:update` after an intentional API change and review the generated
  differences. See [API stability](../reference/stability.md).
- `pnpm lint --max-warnings 0` runs ESLint across TypeScript source files under
  `src/` and test files under `test/` in every workspace package and app (including typed async/exhaustiveness checks, anti-pattern rules, and the shrinking baseline `scripts/eslint-ban-hacks-baseline.json`).
  ESLint uses TypeScript 5.9; `tsc -b` uses TypeScript 7. CI runs lint on Ubuntu with Node.js 24.
- `pnpm boundaries:check` runs `scripts/check-boundaries.mjs` to enforce the 5-layer workspace dependency matrix, public `exports` boundaries, intra-package submodule encapsulation, and zero runtime value cycles (freezing legacy test escapes and type-only cycles in the shrinking `scripts/boundaries-baseline.json`).
- `pnpm baselines:check` validates the integrity of `scripts/boundaries-baseline.json`, `scripts/eslint-ban-hacks-baseline.json`, and `scripts/file-size-baseline.json`; PR CI additionally diffs against the base commit so none of these baselines can grow.
- `pnpm file-size:check` runs `node scripts/check-file-size.mjs --all` across all tracked files to enforce the 20,000-byte limit and baseline hygiene; CI runs this check on Linux with Node.js 24.
- `pnpm format` formats the repository with Prettier (`printWidth: 120`), and
  `pnpm format:check` reports unformatted files without changing them; CI runs the
  check on Linux with Node.js 24.
- `pnpm install` registers the Husky `pre-commit` hook, which runs
  `scripts/check-file-size.mjs` on staged files. In a checkout whose dependencies
  are already installed, run `pnpm run prepare` to register it. A commit fails when a staged file
  exceeds 20,000 bytes (about 5,000 tokens); divide the file by responsibility and
  commit again. Lockfiles, `api/` reports, `docs/i18n/` records and configuration schemas
  are exempt. Markdown files are exempt too, except the documents written for agents:
  files named `AGENTS.md`, `CLAUDE.md` or `SKILL.md`, and the guides that the root
  `AGENTS.md` links to. `scripts/file-size-baseline.json` lists the files that
  exceeded the limit when the hook was introduced; remove a file from the list once
  it fits the limit or is deleted.
- `pnpm docs:check` checks bilingual document pairing, language links, local
  destination files, and code-fence pairing. Review anchors, wording, and examples
  separately.
- `pnpm --filter <package-name> test` checks one package; replace the placeholder
  with its `package.json` name.
- Tests write temporary data under the ignored `.test-output/`. The private
  `@sortedyuan/test-support` package provides `createTestDirectory(t, name)` (creates
  `.test-output/<name>-XXXXXX` and removes it after the test), `trackServer(t, server)` /
  `closeServer(server)` (cleanly closes test HTTP/Net servers including keep-alive connections),
  and `testOutputRoot` for shared fixture directories.
- Workspace `test` scripts launch `node --test` through `scripts/run-node-tests.mjs`, which applies a default per-test timeout (`MAY_TEST_TIMEOUT_MS`, default 120000 ms, overridden by explicit per-test `timeout` options) and preloads `scripts/test-leak-guard.mjs` (if a test worker still has active event-loop handles `MAY_TEST_LEAK_GRACE_MS`, default 5000 ms, after all tests complete, it logs `process.getActiveResourcesInfo()` and fails non-zero instead of hanging).
- `pnpm test` builds the workspace once, runs the offline tests against that build,
  then runs the file-lock checks. Workspace unit scripts run with up to four packages
  in parallel. `pnpm test:unit` uses the existing build artifacts.
- `pnpm test:locks`, after `pnpm build`, checks lock ownership, process termination,
  failed initialization and release through actual package and application APIs.
  Windows also runs controlled pending-delete tests using PowerShell and the
  Windows file API. Test data resides under the ignored `.test-output/file-lock-matrix/`;
  Team patch checks remove the temporary source's application lock files after use.
- `pnpm test:coverage` runs the available coverage checks.
- `pnpm test:fuzz` runs the property-based invariant test suites (powered by `fast-check` via `@sortedyuan/test-support`) with higher iteration counts (default `MAY_PBT_RUNS=500`) across core runtime/session, permissions, shared budgets, scheduler, workspace paths, and provider streams.
- `pnpm test:path-alias` runs the suite with a Windows junction or POSIX symlink
  for temporary paths to detect canonical-path assumptions; `pnpm test:path-alias:smoke` runs a fast path-sensitive smoke subset on Windows and macOS PR CI.
- `pnpm test:package:maybecode`, `pnpm test:package:plugin`, `pnpm test:package:eval`, and
  `pnpm test:package:scheduler` check packed packages in external consumers.
- When changes add, split, or remove publishable packages, modify `dependencies`/`exports` in `package.json`, or touch `scripts/release-packages.json`, run `pnpm test:package:release -- --directory ../release-package-consumers` in addition to individual `test:package:*` checks. This verifies each package's `README`, `LICENSE`, and external consumer `.d.ts` compilation under `skipLibCheck: false` (third-party declarations may transitively require `@types/*` in `dependencies`).
- When verifying cross-platform changes (file locking, POSIX permissions/`fsync`, signals, or process trees) on Windows, inspect `# SKIP` platform-specific cases in affected test suites and ensure error-wrapping and state-transition logic also has platform-independent unit coverage. Avoid overly tight hardcoded timeouts on cold-started child processes when changing test concurrency or adding subprocess tests.

Confirm successful exit codes and review reported failures. A documentation check
does not execute its examples. A package test does not establish live-provider
compatibility.

Set `MAY_GIT_CHECKPOINT_TEST_COMMITS=0` when running `pnpm test:package:maybecode`
to verify startup with automatic Git commits disabled. The default package smoke
configuration enables them.

## Continuous integration

Set the overall deadline for asynchronous tests with the test runner's `timeout` option.
Wait for a readiness event or use `until(t, probe)` from `@sortedyuan/test-support` to observe a state change.
When testing a particular sequence of events, let the test release the waiting operation once it observes the prerequisite state.

The [CI workflow](../../../.github/workflows/ci.yml) runs on pushes, pull requests,
and manual dispatch from **Actions → CI → Run workflow**. It checks Linux with
Node.js 22 and 24, and Windows and macOS with Node.js 24.

Each environment installs locked dependencies, builds, and runs the offline suite
once. Manual dispatch uses the path-alias suite in the Windows job. Linux on Node.js
24 runs the static checks, offline tests and browser suites in parallel jobs.
The offline job also checks example imports, runs the basic example, and checks
May, MaybeClaw and Eval CLI help. The browser job installs headless Chromium for
Web UI, MCP Apps, MaybeCode, MaybeClaw and MaybeCode Desktop. For the real Electron
tests, CI starts Openbox inside Xvfb and waits for `wmctrl -m` to detect the window
manager before testing maximize and restore actions.

Separate Linux and Windows jobs use `.node-version` and check the packed MaybeCode,
plugin host, and evaluation packages. Local May tarballs supply workspace packages;
external dependencies use the pnpm store or registry. The MaybeCode smoke test
configures a Git identity in its isolated home for the initial project checkpoint.

Read job logs in Actions or the PR checks to locate failures. The matrix describes
the tested environments; support claims require successful runs. CI uses no
provider API keys and does not publish packages.

## Checks requiring additional environments

Real provider checks use the relevant `test:integration` command and configured
credentials. Tests that work with any provider use the model profile named by
`MAY_LIVE_MODEL`, or `defaultModel` from `~/.may/config.json` when the variable
is unset. Adapter-specific provider tests select a profile with that adapter:

```bash
pnpm --filter @sortedyuan/maybeclaw test:integration
```

The MaybeCode reasoning effort test requires known reasoning effort capabilities
for the selected profile. Declare `capabilities` for that profile in the
configuration, or select a profile with known capabilities:

```bash
MAY_LIVE_MODEL=<profile> pnpm test:integration:maybecode
```

System clipboard checks require a Windows desktop session:

```powershell
powershell -NoProfile -STA -File scripts/test-terminal-clipboard.ps1
```

Real terminal input, shortcuts, and resizing require terminal verification.
Record the environment and checks performed. Single-Session tool, Skills,
compaction, and retry tests configure `subagents: false`; cancellation checks also
exercise default delegation. Live and desktop checks run separately from CI's
offline suite.

# Evaluate Agent task results

**English** | [简体中文](../../zh-CN/guides/eval.md)

Use `@sortedyuan/eval` to execute the same tasks across model, prompt, tool, permission
or Context configurations and check their actual results. Each trial preserves
execution status, acceptance evidence, infrastructure status, human assistance
and resource use.

This guide is for hosts with explicit acceptance requirements. It begins with
the repository's runnable command suite, then explains how to register real
Agent execution and evaluators. Use Node.js 22.16 or later and the pnpm version
declared in `package.json` when running repository commands.

## Running a trusted suite

The private CLI loads a JavaScript suite exporting `experiment` and `registry`.
Importing it executes code with host filesystem, process and network permissions.
Load only trusted modules. The included suite uses actual files and Node.js
processes and requires no model credentials.

1. In the repository root, ensure dependencies are installed and built with
   `pnpm install --frozen-lockfile` and `pnpm build`.
2. Validate the included suite:

   ```powershell
   pnpm eval validate --suite apps/eval/examples/suite.mjs
   ```

   The validation command prints `Validated file-artifact` for the unchanged
   default suite. Validation checks configuration without starting trials.

3. Run the experiment and inspect its report:

   ```powershell
   pnpm eval run --suite apps/eval/examples/suite.mjs --output .eval-results
   pnpm eval report --experiment .eval-results/file-artifact
   ```

   The suite plans two trials, writes `result.json` containing an uppercase
   message, and checks the file independently. Inspect execution, acceptance
   and infrastructure outcomes for both trials. Trial IDs and timings vary.
   Reports are saved as `report.json` and `report.md` in the experiment directory.

4. Keep reports and evidence for review. Existing experiment IDs cannot be reused
   for a new run; set `MAY_EVAL_EXAMPLE_ID` to a new ID before repeating the suite.
   To continue interrupted planned work, use the [restart procedure](#restart-and-retry).

`--output` is the store root; the experiment is stored in its own identity-named
directory. Keep that root outside candidate workspaces. Reports remain available
when trial execution or acceptance fails, and the CLI returns a nonzero status.
SIGINT and SIGTERM request cancellation and preserve admitted trial records.

The bundled file-artifact suite executes an actual command which writes a file,
then verifies that file independently. It verifies the evaluation lifecycle and
CLI. Data from that suite describes command execution, without measuring model
task-solving ability. Real Agent evaluation uses the Application or Coordination
adapter with the host's configured model and permission policy.

The [five-arm collaboration experiment](../../../apps/eval/examples/README.md)
compares a single Agent with four combinations of delegation guidance and
sibling messaging. Run its offline tests first. The live suite uses the configured
model and incurs provider usage.

Library hosts can run registered experiments with the following function. Its
inputs are an `EvalExperiment`, the matching `EvalRegistry`, a host-controlled
store directory and a cancellation signal:

```ts
import { EvalRunner, type EvalExperiment, type EvalRegistry } from "@sortedyuan/eval";
import { FileEvalStore } from "@sortedyuan/eval/file-store";

export async function evaluateExperiment(
  experiment: EvalExperiment,
  registry: EvalRegistry,
  directory: string,
  signal: AbortSignal,
) {
  const runner = new EvalRunner({
    registry,
    store: new FileEvalStore({ directory }),
    signal,
    onTrial: (state) => console.log(state.trial.id, state.taskVerdict),
  });
  runner.validate(experiment);
  return await runner.run(experiment);
}
```

## Cases, variants and registries

An `EvalCase` declares `id`, `version`, `description`, `input`, `environment`,
`evaluators` and `limits`. Each component reference contains an `id`, `version`
and optional JSON `options`. At least one evaluator must be `required`.
`requiredCapabilities` requests environment capabilities; `evaluateAfterLimit`
allows evaluation after an execution limit when termination has been confirmed.

`EvalVariant` declares an execution component and a JSON `configuration` snapshot.
It may override `runBudget` and mark `assisted` execution. Credentials remain in
host configuration, outside the serialized snapshot. Configuration references,
model names, prompt versions and tool versions belong in that snapshot.

`EvalExperiment` fixes its identity, cases, variants, repetition count,
concurrency, seed and evidence policy. `EvalRegistry` holds explicitly registered
environment, execution and evaluator components. Exact component versions are
validated before work starts. Validation also checks budgets, timeouts, identities,
required evaluators and requested environment capabilities.

Register components with `registerEnvironment()`, `registerExecution()` and
`registerEvaluator()`. Host callbacks and their captured configuration are trusted
implementation code. Save their meaningful settings in component options or the
variant snapshot and change the component version whenever behavior changes.

The runner saves the complete trial plan and configuration fingerprints before
executing any task. Every `case × variant × repetition` receives a unique trial
identity. A seeded, interleaved schedule distributes variant execution order.
The seed controls that order; provider randomness has its own configuration.

## Environment lifecycle

`EvalEnvironmentAdapter.prepare()` creates independent resources and returns a
`PreparedEnvironment`. Its `executionTarget` exposes only resources needed for
candidate execution. After all Agent work terminates, `freeze()` returns the
`EvaluationTarget`. `dispose()` cleans up owned resources and supports repeated
calls. Restart recovery uses the environment's `recover()` hook when available.

The capability fields are `independentResources`, `filesystemIsolation`,
`processIsolation`, `networkIsolation`, `credentialIsolation` and optional
`protectedEvaluationResources`. A local directory
copy creates independent files while host processes still retain host permissions.
It cannot enforce access restrictions on acceptance code, answers or credentials.
Cases requiring those restrictions must request suitable capabilities and use a
host-supplied isolated environment. Capability declarations are host promises;
validate the actual environment through its own installation and isolation tests.

Acceptance programs, expected answers, store files and grading credentials stay
outside the candidate workspace. Services require independent databases,
namespaces or accounts. Environments without independent resources reject
concurrent execution. Process, network and credential boundaries are managed by
the environment rather than inferred from directory placement.

`createLocalDirectoryEnvironment({ sourceDirectory, rootDirectory, id?, version?,
maxFiles?, maxBytes?, excludeNames? })` provides the built-in directory adapter.
Its defaults limit snapshots to 10,000 files and 67,108,864 bytes. `.git`,
`node_modules`, `.env`, `.env.*` and `.eval-results` are excluded by basename; hosts add
project-specific exclusions. Baseline and frozen snapshots remain available for
later evaluation; disposal removes the active candidate workspace. Hosts manage
retention of those snapshots and the store separately.

## Execution and cancellation

Trials follow `prepare → execute → freeze → evaluate → cleanup`. Every stage
records its start, end, duration and outcome. Records are persisted before stage
transitions. Each stage has its own timeout; execution also receives a `RunBudget`.

An execution adapter creates an `EvalExecution` with `execute()`, `cancel()` and
`close()`. It must report `terminationConfirmed`. On timeout or cancellation the
runner requests termination, waits for confirmation and preserves evidence.
Without confirmation it records `termination-unconfirmed` and prevents evaluation
that could modify resources still used by the Agent. Cleanup failures are retained
alongside the original failure.
Pending freeze and evaluation work must finish before environment disposal.
Unconfirmed evaluator termination retains the environment and stops further
evaluation. If waiting exceeds the cleanup limit, the resource remains available
for host inspection.

`createCommandExecutionAdapter({ id, version, command, confirmTermination?,
validate? })` runs an explicit executable and argument array in an absolute
working directory. `confirmTermination({ context, command, outcome, signal })`
is the host's verification that every process started for the task has terminated.
The process outcome's `processTerminationConfirmed` refers to the immediate
process. A successful exit alone cannot establish termination of its descendants.
Without a host verifier the execution reports `terminationConfirmed: false`, and
the runner retains the active directory for inspection.

`createNodeCommandExecutionAdapter({ id, version, command, validate? })` supports
trusted Node.js programs. The command returns an absolute `script` and `cwd`,
with optional `args`, `env` and `maxOutputBytes`. It uses Node's `--permission`
mode, grants reads of the script and working directory and writes within that
directory, and denies child processes, workers, native addons and WASI.
`NODE_OPTIONS` and `NODE_PATH` overrides are rejected. This allows termination
confirmation for that controlled program when its process terminates.
Node permission mode supports trusted code; enforced process and credential
isolation still requires the host environment's corresponding capabilities.

The Application adapter consumes Application events and preserves Session and
Run identities. The Coordination adapter waits for the task graph and records
coordination and node execution identities. Yielded, waiting and recovery states
need explicit host handling. Permissions are provided by the host: policy
approvals and real human approvals are recorded, and unavailable interaction
terminates with an explicit result. Human waiting time is accounted separately.

`createApplicationExecutionAdapter({ version, open, input?, approvals?,
continueAfterYield?, maxContinuations? })` is exported by `@sortedyuan/eval/application`.
Its `open({ context, tracer, budget })` callback must return a fresh
`AgentApplication`. Supply `tracer` to that Application and use
`budget.wrapModel(realModel)` with either `budget.wrapTools(realTools)` or
`budget.wrapToolExecutor(realExecutor)`. The budget spans all inputs and
continuations. Without a custom `input()` mapper, case messages must all have
`role: "user"`. The default continuation limit is 32.
Its output preserves final text as `text` and structured values as a `json`
array; absent content is omitted.

`createCoordinationExecutionAdapter({ version, create, outputTaskId?, approvals? })`
is exported by `@sortedyuan/eval/coordination`. Its `create({ context, tracer, budget })`
callback creates a fresh `CoordinationRuntime`, and all model and tool routes use
the same supplied budget wrappers. Limits apply across the complete task graph.
An unbound budget is rejected. `outputTaskId` selects a task's final text; without
it the execution result includes all task identities, states and final texts.

An approval handler supplies `decide(request, signal)`. Set its `assisted: true`
for human decisions; fixed host policies remain automatic. A variant may explicitly
set `assisted: true`. Recorded human interventions also mark its report as assisted.
The adapter processes approval requests and decisions and measures waiting.
Telemetry evidence retains request and Session identities, request and resolution
timestamps, decision and status, without tool input.

## Restart and retry

For the included suite, resume with its original module and experiment directory:

```powershell
pnpm eval resume --suite apps/eval/examples/suite.mjs --experiment .eval-results/file-artifact
```

Restore the same `MAY_EVAL_EXAMPLE_ID` if it was set when creating the experiment.

`resume()` preserves completed trials and starts only trials which have not
started. Previously started trials without a final state become `interrupted`.
If execution began, the execution adapter's optional `recover()` must confirm that
it terminated before the environment's `recover()` performs cleanup. Without
confirmation the record retains `termination-unconfirmed` and its directory stays
available for host inspection. Unstarted trials still use independent resources.
Registry versions and experiment fingerprints must match the accepted plan.

Pass the original trusted experiment to `resume(experimentId, experiment)`,
`retry(experimentId, trialId, experiment)` or
`evaluateTrial(experimentId, trialId, evaluatorId, experiment)` when it contains
runtime redaction callbacks. Manual grading uses
`grade(experimentId, trialId, evaluatorId, result, experiment)` for the same purpose.
The CLI restores this experiment from `--suite`, including its optional grade flag.
Callback identities and versions are persisted; a missing required callback
prevents continuation.

The API's explicit `retry()` creates a new trial linked by `retryOf`, preserving
the original result. There is no automatic task rerun. Provider retries follow
the variant's provider policy and are included in request-attempt accounting.
Storage corruption or incompatible schema versions fail immediately.

## Evaluators and grading

An `EvalEvaluator` receives the fixed target, execution result, case, variant,
options, evidence sink and event emitter. It returns a verdict, checks, optional
scores and evidence references. Built-in evaluators cover commands, JSON Schema,
file changes and composition. Command checking specifies executable, arguments,
working directory and timeout. File checks inspect allowed change scope and
declared contents. Mature formats use their corresponding parsing libraries.

The built-in factories are:

- `createCommandEvaluator({ id, version, command, confirmTermination?, expectedExitCode?, validate? })`
- `createNodeCommandEvaluator({ id, version, command, expectedExitCode?, validate? })`
- `createJsonSchemaEvaluator({ schema, read?, id?, version? })`
- `createFileChangesEvaluator({ allowedPaths, requirements?, id?, version? })`
- `createCompositeEvaluator({ id, version, evaluators })`
- `createHumanEvaluator(id?, version?)`

Commands use explicit executable and
argument arrays. The schema evaluator inspects `execution.output` unless `read()`
supplies a value. File requirements support existence, exact text, included text
and SHA-256 checks against the frozen snapshot. Allowed paths are exact normalized
relative paths. Composite evaluators execute their registered checks in order.

The general command evaluator requires the same host termination verification as
the general execution adapter. Missing confirmation produces
`termination-unconfirmed` and an inconclusive evaluation. The Node evaluator uses
the same controlled Node permission mode and absolute script/working-directory
configuration as the Node execution adapter.

File validation recomputes the frozen directory's complete manifest and compares
paths, byte counts and SHA-256 values with the stored snapshot before evaluating
requirements. Changed snapshot contents reject evaluation. `readEvaluationFile()`
requires a normalized relative path and a regular file within the frozen directory,
rejects symbolic links, and enforces its byte limit both before and after reading.
Its default limit is 1,048,576 bytes; hosts may supply an explicit positive limit.

Required results determine `taskVerdict`: any failed required check yields
`failed`; all required checks passing yields `passed`; otherwise it is
`inconclusive`. Optional checks retain evidence and scores without changing that
verdict. A case can make a declared score threshold part of its evaluator.

Human review returns `awaiting-review`. A later grade appends an evaluator revision
and preserves earlier revisions. To submit a JSON `EvaluationResult`:

```powershell
pnpm eval grade --experiment .eval-results/file-artifact --trial <trialId> --evaluator <evaluatorId> --result ./review-result.json
```

Add `--suite ./suite.mjs` when the experiment declares a custom redactor.

`createModelEvaluator({ version, modelId, promptVersion, rules, model, runBudget,
input?, responseFormat?, scoreThresholds?, id? })` runs a real May model call for optional model
grading. The host provides the model and rubric. The evaluator preserves the
model identity, prompt version, rules, schema, raw result and evidence, and keeps
candidate content in the data being graded. Scores range from zero to one.
Invalid output, inconsistent checks or failed grading requests produce an
`inconclusive` result. Candidate and grader consumption are recorded separately.
`scoreThresholds` may be declared in the registered evaluator or its case reference
options. Each threshold is in `[0, 1]`; a missing requested score is inconclusive
and a score below its threshold fails the corresponding check. Unspecified scores
have no inferred threshold.

## Outcomes and metrics

Each trial preserves `executionStatus`, `taskVerdict` and `infrastructureStatus`
separately. A task may satisfy acceptance after hitting a limit; the record still
preserves `limited` execution. Infrastructure errors preserve the failing stage
and error code. Unknown causes remain `unknown`.

The runner records duration, approval waiting, model calls, provider attempts,
retry waiting, tool calls and errors, Context compactions, human interventions,
tokens and cost. Stable event identities prevent double counting. Missing usage
or pricing remains missing with a reason. `UsageCost` includes completeness and
the price version supplied by the host. Grader metrics have their own totals.

Application and Coordination adapters propagate Core telemetry correlation and
can associate trial evidence with Session, Run, coordination and trace identities.
Assessment revisions can be projected into Observability `TaskAssessment`;
EvalStore remains the durable experiment source. A DiagnosticsStore is useful
for correlated inspection and has its own retention limits.

## Evidence and persistence

`FileEvalStore({ directory })` stores versioned JSON plans, trial states, JSONL
events and evidence files. Each experiment permits one writer through the OS file lock
`writer.lock`. The operating system releases it after process termination. The store
replaces state atomically and checks identities and schemas during reads and writes.
Keep the lock file in place while any process uses the experiment.

Each JSON record uses adjacent `.access` and `.access.gate` files to coordinate
reads, initial plan creation and atomic replacement across processes. Access waits
up to 30 seconds. The first access requires directory write permission to create
the marker files. Keep them while processes use the store. To upgrade an existing
store, stop its readers and writers, update them together and allow directory
writes to initialize the marker files. Existing JSON files use the same format.

Default events include allowlisted accounting and identity fields. The evidence
policy limits item bytes, trial bytes and item count. Content retention requires
`retainContent: true`. A host `redact` function removes project-specific secrets
before persistence. Do not place credentials in input, component options or
configuration snapshots. Hosts own filesystem access, backups, retention and
deletion of the plaintext records.
The same redaction also covers retained output, error messages, evaluation check
messages and evidence labels.

| Object                  | Default or fixed limit                  |
| ----------------------- | --------------------------------------- |
| Plan and state record   | 32 MiB                                  |
| Telemetry event         | 64 KiB                                  |
| Trial event file        | 20,000 events or 16 MiB                 |
| In-memory metrics scope | 10,000 unique events                    |
| Evidence item           | 65,536 bytes by default                 |
| Trial evidence          | 1,048,576 bytes and 64 items by default |

These limits stop work with
an explicit error. Full execution output is retained only with `retainContent: true`
and is subject to redaction and evidence size limits.

A custom `redact` callback requires `redactorId` and `redactorVersion` in its
evidence policy. These fields are saved and compared, while the callback stays in
the trusted host. Restoring the same callback is required after a restart.

The default limits are 65,536 bytes per evidence item, 1,048,576 bytes per trial,
and 64 items. Identifiers use 1–128 characters from letters, digits, `.`, `_` and
`-`, beginning with a letter or digit. JSON values must be finite, lossless and
no more than 32 levels deep. Configuration fields with credential names are
rejected before execution. Host redaction remains necessary for project-specific
credentials inside text.

## Reports and comparison gates

Reports use all planned trials as the success-rate denominator. A success needs
normal completed execution, passed required acceptance, and successful
infrastructure handling. They also show unstarted, failed, cancelled, limited,
interrupted, inconclusive and awaiting-review records. Assisted and automatic
variants retain separate summaries.

Comparison requires matching case, environment and evaluator versions and
fingerprints. It includes all repetitions, per-case changes, metric coverage and
time and cost distributions. Incomplete metrics remain visibly incomplete.
Time and cost comparisons use the same case set.

```powershell
pnpm eval compare --baseline .eval-results/baseline --candidate .eval-results/candidate
pnpm eval compare --baseline .eval-results/baseline --candidate .eval-results/candidate --thresholds ./thresholds.json
```

Thresholds explicitly specify the minimum success rate, permitted regression and
cost limits. No thresholds are inferred. A rejected gate returns a nonzero status
and retains its comparison report.

```json
{
  "minimumSuccessRate": 0.9,
  "allowedRegressedCases": [],
  "maxCostIncreaseRatio": 0.1
}
```

`minimumSuccessRate` is in `[0, 1]`. An empty `allowedRegressedCases` permits no
case regression; omitting it leaves that gate unconfigured. A cost ratio of `0.1`
permits a 10% increase and requires complete measurements in the same currency.
Without a thresholds file comparison checks compatibility and reports changes.
Use `--baseline-variant` and `--candidate-variant` when either experiment contains
multiple variants. Uninstrumented external commands report model consumption as
unknown, so they cannot satisfy a complete-cost comparison gate.

## Package scope and verification

The release package scope for this feature is `@sortedyuan/eval`.
`@sortedyuan/eval-cli` and executable suites remain private. Public runtime dependencies
include Core, Application, Coordination, Observability and Permissions as well as
the libraries used for schema validation and process cancellation. Packed-consumer
verification checks installation and execution outside the repository.

```powershell
pnpm --filter @sortedyuan/eval test
pnpm --filter @sortedyuan/eval-cli test
pnpm test:package:eval
pnpm test:integration:eval
pnpm docs:check
```

Offline tests use actual files, processes, environment preparation and command
acceptance. Real-model integration requires configured provider access and records
the model, usage and acceptance evidence. Passing offline tests establishes
lifecycle and acceptance behavior. Model success, isolation enforcement and
performance conclusions require their corresponding real environment evidence.

`test:integration:eval` reads the host's May configuration through
`loadMayConfig()` and selects its configured provider and model. It executes real
single-Agent and task-graph trials, model grading, permission handling and budget
checks and consumes provider quota. Records remain under the ignored `.test-output/eval-agent/run-*` for review; they
describe the configured tasks and model used in that execution.

## Run MaybeCode in Terminal-Bench

The [repository harness](../../../benchmarks/terminal-bench/run.mjs) defaults to the
`sound-change-cascade` CPU task from [Terminal-Bench 4.1.0](https://github.com/harbor-framework/terminal-bench/releases/tag/v4.1.0).
Harbor runs the Agent and official verifier in separate containers and owns the trial
records. The harness uses Harbor's ACP runner with automatic tool approval, disables
Git management inside the container and does not upload results.

Use a trusted checkout and trusted container images. On Windows, use PowerShell 7
in the repository root, Docker Desktop with its Linux engine, and WSL2 Ubuntu 22.04
with Git, uv, npm, and a standalone Linux x64 Node.js 24 binary. Set `MAY_TB_DISTRO`
to change the default WSL distribution `Ubuntu-22.04`. Use a drive mounted under
`/mnt`. Harbor uses the Docker Desktop guest proxy socket as WSL root in a private
mount namespace. The containers have network access. Protect local reports and
traces, which may include prompts, model outputs and commands.

1. Install the workspace dependencies. Build and pack the local May workspaces
   and assemble a Linux snapshot. Preparation needs network access on first use.
   Run preparation again after changing the source. Use `-SkipBuild` only with
   fresh build outputs. The harness pins Harbor 0.30.0 and ACP client 0.12.1.

   ```powershell
   pnpm install --frozen-lockfile
   ./benchmarks/terminal-bench/prepare.ps1
   node --test benchmarks/terminal-bench/harness.test.mjs
   ```

2. Check the transport without model credentials. The local mini tasks check a
   JSON total and a build order. Both commands use scripted model responses.
   The Harbor smoke trial only calls the shell and expects a zero task reward.
   Check for `end_turn` and a completed tool call. These checks measure connectivity.

   ```powershell
   node benchmarks/terminal-bench/mini.mjs --variants D --tasks totals,order
   node benchmarks/terminal-bench/run.mjs smoke --variants D
   ```

3. For live inference, select an `openai-responses` model in `~/.may/config.json`
   with a local endpoint of the form `http://127.0.0.1:<port>/v1`. Use
   `--profile <name>` to override `defaultModel`. The host forwards requests
   for that model through a disposable token and keeps the provider key on the
   host. These commands spend model quota. Variant D allows 100 inference requests
   per trial by default. The mini Agent limit is five minutes. Harbor uses the
   Agent timeout from `task.toml`, capped locally at 30 minutes by default, with one
   trial attempt and no automatic trial retries.

   ```powershell
   node benchmarks/terminal-bench/mini.mjs --live --variants D --tasks totals,order --repeat 2
   node benchmarks/terminal-bench/run.mjs run --variants D
   ```

Preparation checks out only `sound-change-cascade` by default. For `run.mjs`,
pass `--tasks sound-change-cascade` or a comma-separated list of local directory
names under the prepared checkout's `official/tasks`. Selection never fetches
missing tasks or adds tasks to the run. The harness checks the pinned Git commit
and file contents before running, then compares Harbor's checksum with the local
task. It reads `task.version` and `artifacts` from each `task.toml`.

Additional tasks need a single Linux CPU step, network access for the Agent,
a separate verifier and a single digest-pinned Debian-based `python:3.12` image
with `/usr/local/bin/python`. Compose, custom verifier environments and host
environment variables are unsupported. Declare explicit files with extensions under
`/app`, without globs or directory entries. Only the default task has been tested
with Harbor. Check each additional task with `smoke` before using live inference.

For comparisons, run preparation with `-Baseline` when building the baseline, then
prepare the candidate in the same checkout. Alternatively set `MAY_TB_BASELINE`
to a saved build ID. Request a matrix with `--variants A,B,C,D,E,F,G`. Each
repetition runs the selected variants in order for each task. A and E use the
saved baseline with delegation disabled and enabled respectively. B uses the
current single Agent with 64 steps. C adds budget awareness and D adds delivery
support. F uses the current delegation implementation with 32 main steps and both
features off. G enables both features and reserves eight of 100 shared model calls
and two minutes for the main Agent. Changes between builds can affect multiple features.

### Compare resource limits and delegation

Select one or more variants with `--variants G,H,I,J,K,L`. All six use the
current build and receive the same task instructions. The harness leaves the
decision to delegate to the Agent on the official benchmark. Larger limits
can increase model use, elapsed time and cost.

G through K inherit delegation guidance and the built-in `worker` messaging
setting from the build. Check `limits.request.guidance` and
`limits.request.workerMessaging` before comparing builds. Missing values in
older builds appear as `unknown`. K limits depth to 2, where children can
still exchange messages when sibling messaging is enabled.

| Variant | Relay requests | Shared calls | Shared time | Main steps per Run | Changes                                                                                                   |
| ------- | -------------: | -----------: | ----------: | -----------------: | --------------------------------------------------------------------------------------------------------- |
| G       |            100 |          100 |      15 min |                 32 | Reserve 8 calls and 120 seconds for the main Agent.                                                       |
| H       |            180 |          180 |      15 min |                 32 | Increase only the two call limits.                                                                        |
| I       |            180 |          180 |      30 min |                 80 | Reserve 12 calls and 120 seconds. Give each child Run 64 steps, 64 calls, 128 tool calls and 750 seconds. |
| J       |            180 |          180 |      30 min |                 80 | Add a soft target of 24 child calls to I. Use a finalization multiplier of 1.5.                           |
| K       |            180 |          180 |      30 min |                 80 | Add adaptive admission, automatic strategy, a 5-second batch window, concurrency 3 and depth 2 to J.      |
| L       |            180 |            — |           — |                180 | Run a single Agent with delivery and budget awareness.                                                    |

G and H use the build's child defaults of 24 steps, 24 model calls, 48 tool
calls and 300 seconds per Run. Request time remaining after the main reserve
can further shorten child time. See [subagent delegation](subagent-delegation.md)
for the accounting rules. Soft targets leave hard limits in place.

Override each limit independently. The options affect every selected variant.
Removing both call ceilings can spend substantial quota. The Agent timeout,
Run limits and storage bounds still apply.

- `--request-limit N` caps authenticated generation requests to the relay.
  A–G default to 100 and H–L to 180. Use `off` to disable this cap.
- `--shared-calls N` sets May's request-wide call limit for G–K, including
  retries and compaction. Use a safe integer above the main reserve.
  Use `off` to set `maxModelCalls` to `null` and omit the call reserve.
  The journal still holds up to 10,000 entries.
- `--agent-timeout-seconds N` sets a positive integer cap for `run.mjs`. Harbor
  uses the smaller of this and the task's Agent timeout. Use `official` for
  the task timeout alone, which is 28,800 seconds for `sound-change-cascade`.
  This option leaves the verifier and May's shared time limit unchanged.

### Check delegation and read the report

To exercise delegation explicitly, prepare both builds for the comparison below
and run the optional `handoff` task. It requires live inference with a variant
from E through K and spends model quota.
The default mini task remains `totals`.

```powershell
node benchmarks/terminal-bench/mini.mjs --live --variants E,F,G --tasks handoff --repeat 2
```

For `handoff`, the main Agent checks a worker's stock calculation and combines it
with its own. `reward` measures the answer alone. `delegated` requires a completed
`delegate_tasks` call in the main Session and a matching worker Session with
`files: []` that read `input.json` and completed without using shell or write tools.
`success` also requires evidence that the main Agent read the input, wrote
`answer.json` and read it back. Inspect `usage.handoff` for those checks. They
verify tool activity and file contents. The Agent's reasoning remains unverified.

Use `usage.outcomes` to count Run outcomes. A child stopped to preserve
delivery capacity counts as `limited`. Other failures, including hard Run
budget failures, count as `failed`. The raw Session counts in `usage.events`
include both under `run.failed`. A parent can yield and resume in another Run
with the same task ID. A missing terminal event leaves the Run `incomplete`.

Read each trial's `limits` alongside `settings`. The source identifies a build
default, a variant, a command option or a task limit. Older builds can lack
defaults, shown as `unknown`. The task's `officialAgentTimeoutSeconds` and
effective `agentTimeoutSeconds` show whether the local cap shortened the trial.
Check `reconciliation` for differences between relay requests, forwarded calls,
Session attempts and the request journal. A full relay only counts as blocking
when it actually refuses a request. Missing measurements stay null.

Use `hardLimited` for observed hard stops such as a refusal by the relay, an
Agent timeout or an exceeded Run budget. `childLimited` includes child budget
and reserve stops. `limited` combines these signals even if the main Agent
ends normally. A voluntary partial result alone sets only `partial`.
`partialSubmissions` and `completeSubmissions` count
`submit_result` calls followed by a yield. Check `children` for the latest
outcome across Runs. `deferred` and `rejected` count task proposals outside
the accepted batch.

Compare `zeroCompletedChildren` against `childrenWithRun` and
`zeroReservationChildren` against all `childTasks` when a ledger is available.
`dispatchToRunMs` measures time from a successful delegation receipt to the
first child Run and includes startup. `delaysMeasured` gives the sample size.
`concurrentToolMs` counts elapsed time in overlapping tools across Sessions.
`repeatedChildInputs` counts distinct identical inputs to read, glob, grep,
shell or fetch across multiple child tasks. These matches can include useful checks.

Inspect `usage.runs` by Session, Run and task ID. Each entry records the stop
reason, budget dimension when known, elapsed time when available, model
attempts, token usage, tool activity and partial results. Check `complete`
before comparing token totals. The `partial` entries include tool result
digests, file paths when available and numeric scores reported by the Agent.
These claims require independent verification. The collector omits command
text, raw error messages and file contents. An untyped error may have only
its class and digest. Treat task IDs and paths as local data.

Inspect `.test-output/terminal-bench/runs/<id>/report.json` for model and reasoning
settings, build commit, dirty flag and digest, task checksum, tool errors, stopping
reason, usage and rates across all planned trials. Each record's `systemPrompts`
groups requests by the SHA-256 digest of the `instructions` string and stores the
count in `requests`. A missing string gives `sha256: null`. This field omits the
prompt text. Check `reward` separately from
`success`, which also requires the files, an error-free trial and `end_turn`.
`delivered` checks presence only. For `sound-change-cascade`, `trainMatchRate`
and `hiddenMatchRate` use independent verifier results when available.
Missing costs remain null. To estimate complete
usage, supply `--prices <file>` with a May `TokenPrices` JSON object in USD per
million tokens. Inspect the Harbor trial's `agent/trajectory.json` and
`verifier/reward-details.json` for details.

Run `node benchmarks/terminal-bench/compare.mjs <G-report.json> <candidate-report.json>`
on completed reports, or pass the same path twice for a matrix containing G.
The command checks model settings, harness versions, prices and task checksums.
It reclassifies historical limits from the saved evidence, reads available
verifier details beside older reports and prints `changeFromG` as candidate
minus G. Missing measurements prevent a mean difference. Check the trial counts
and build digests before interpreting changes. Retain the prepared builds and
`may-terminal-mini` images while comparing runs. Remove only unused snapshots,
images and local evidence after review.

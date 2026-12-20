# Executable evaluation suite

**English** | [简体中文](README.zh-CN.md)

The suite starts a real Node.js command in each independent directory. It reads
`input.json`, writes `result.json`, and runs independent command, JSON Schema and
file-change acceptance checks. Two repetitions run concurrently. The case is a
deterministic file task for lifecycle verification; its records measure command
execution. Real model evaluations use the public Agent adapters.

```powershell
pnpm eval validate --suite apps/eval/examples/suite.mjs
pnpm eval run --suite apps/eval/examples/suite.mjs --output .eval-results
pnpm eval report --experiment .eval-results/file-artifact
```

`MAY_EVAL_EXAMPLE_ID` selects a fresh experiment identity for another execution.
`MAY_EVAL_EXAMPLE_WORKSPACE_ROOT` overrides the workspace root `.eval-workspaces`.
The execution adapter uses Node's `--permission` mode with reads of its script
and working directory and writes within the working directory. The verifier uses
the same permission restrictions for its frozen directory. Child processes,
workers, native addons and WASI remain disabled, so each managed command can
confirm termination after its immediate process exits. Use the suite with trusted
programs. Suite loading and evidence handling retain host permissions; enforced
isolation requires a host environment with the required capability declarations.

## Compare delegation guidance and sibling messaging

The [collaboration experiment](../../../packages/eval/scripts/collaboration/suite.mjs)
starts each trial with a single root in the same `CoordinationRuntime`. The model decides
whether to delegate, how to divide the work and when to stage a second batch. In D and E,
workers with the same parent can exchange messages. The suite uses the normal delegation
prompts and message policy. A read-only workspace and two task levels keep recursive
delegation and concurrent writes out of these comparisons.

| Arm | Root delegation | Strategy guidance | Sibling messaging and usage instructions |
| --- | --------------- | ----------------- | ---------------------------------------- |
| A   | Off             | None              | Off                                      |
| B   | On              | baseline          | Off                                      |
| C   | On              | adaptive          | Off                                      |
| D   | On              | baseline          | On                                       |
| E   | On              | adaptive          | On                                       |

The four cases cover a billing boundary, independent modules, a sequential data dependency
and a producer/consumer contract mismatch. A deterministic grader checks reads of the
required source files and compares the final JSON with an independent expected value.
Neither delegation nor messaging earns points. Each trial gets a fresh copy, the same model
and a shared budget of 20 model calls, 32 tool calls and 180 seconds, with six tasks at most
and two concurrent slots. Three repetitions produce 60 trials by default. Trials run serially
and seed 42 fixes the arm order within each case and repetition.

After building, run the scripted model against all 20 combinations from the repository root
without provider credentials.

```powershell
node scripts/run-node-tests.mjs packages/eval/test/collaboration.test.mjs
```

The live suite loads the default model from `MAY_CONFIG_PATH` or `~/.may/config.json`.
Choose a model with tool support. Set `MAY_EVAL_REPETITIONS` to adjust the repetition count.
`validate` loads the configuration. **The run command sends tasks and fixture contents to
the provider and consumes model credits.** Use a fresh experiment ID for each run and keep
the model, pricing and tool settings fixed across arms.

```powershell
$suite = "packages/eval/scripts/collaboration/suite.mjs"
$env:MAY_EVAL_EXAMPLE_ID = "collaboration-01"
$result = ".test-output/eval-results/$env:MAY_EVAL_EXAMPLE_ID"
pnpm eval validate --suite $suite
pnpm eval run --suite $suite --output .test-output/eval-results
node packages/eval/scripts/collaboration/summarize.mjs "$result/report.json"
pnpm eval compare --baseline $result --baseline-variant B --candidate $result --candidate-variant C
```

Inspect each trial's `execution.output.collaboration` in `report.json` for the task tree,
file reads and messages. A message's `deliveredTurn` records inbox assignment and cannot
show whether the recipient acted on it. Compare success, time, tokens and tool calls per
case alongside delegation frequency, worker counts, repeated reads, messages and deliveries.
Treat missing usage as unknown.

A→B measures the change from offering delegation. B→C and D→E measure the effect of
adaptive guidance with messaging off and on, respectively. B→D and C→E measure the effect
of offering messaging under each prompt. The success-rate contrast `(E-D)-(C-B)` describes
how messaging changes the effect of adaptive guidance. These comparisons measure tool
availability even when the model chooses to skip a tool. The small sample can reveal issues
and suggest hypotheses. Larger repositories, write tasks and other models need separate tests.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createTestDirectory, until } from "@sortedyuan/test-support";
import {
  EvalRegistry,
  EvalRunner,
  createEvalPlan,
  nodeEvalCommand,
  startEvalProcess,
  validateExperiment,
} from "../dist/index.js";
import { FileEvalStore } from "../dist/file-store.js";
import { setEvalProcessDrainTimeoutForTesting, terminateEvalChildProcess } from "../dist/process-termination.js";

function errnoError(code) {
  return Object.assign(new Error(code), { code });
}

test("nodeEvalCommand rejects NODE_*, LD_*, DYLD_*, and OPENSSL_* runtime overrides", async (t) => {
  const cwd = await createTestDirectory(t, "eval/node-env-blocklist");
  const script = join(cwd, "script.mjs");
  for (const key of [
    "NODE_OPTIONS",
    "NODE_PATH",
    "NODE_EXTRA_CA_CERTS",
    "NODE_TLS_REJECT_UNAUTHORIZED",
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
    "DYLD_INSERT_LIBRARIES",
    "OPENSSL_CONF",
  ]) {
    assert.throws(
      () => nodeEvalCommand({ script, cwd, env: { [key]: "/tmp/evil" } }),
      /runtime options/u,
      `expected ${key} to be rejected`,
    );
  }
  const safe = nodeEvalCommand({ script, cwd, env: { SAFE_EVAL_FLAG: "1" } });
  assert.equal(safe.env.SAFE_EVAL_FLAG, "1");
});

test("terminateEvalChildProcess reports taskkill errors and timeouts and guards POSIX PID reuse", async () => {
  assert.equal(
    await terminateEvalChildProcess(
      { pid: process.pid, exitCode: null, signalCode: null },
      {
        platform: "win32",
        timeoutMs: 200,
        spawnTaskkill() {
          return spawn(process.execPath, ["-e", "process.exitCode = 1"], { stdio: "ignore" });
        },
      },
    ),
    false,
  );

  assert.equal(
    await terminateEvalChildProcess(
      { pid: process.pid, exitCode: null, signalCode: null },
      {
        platform: "win32",
        timeoutMs: 60,
        spawnTaskkill() {
          return spawn(process.execPath, ["-e", "setInterval(() => {}, 60_000)"], { stdio: "ignore" });
        },
      },
    ),
    false,
  );

  const killed = [];
  assert.equal(
    await terminateEvalChildProcess(
      { pid: 412, exitCode: 0, signalCode: null },
      {
        platform: "linux",
        timeoutMs: 200,
        kill(targetPid, sig) {
          if (sig !== 0) killed.push([targetPid, sig]);
        },
        async runCommand() {
          return "  412   412 Ss\n  413   412 S\n";
        },
      },
    ),
    false,
  );
  assert.deepEqual(killed, []);

  assert.equal(
    await terminateEvalChildProcess(
      { pid: 412, exitCode: null, signalCode: null },
      {
        platform: "darwin",
        timeoutMs: 200,
        kill() {
          throw errnoError("EPERM");
        },
        async runCommand() {
          return "  412   412 Z\n";
        },
      },
    ),
    true,
  );
});

test(
  "startEvalProcess bounds pipe drain on detached grandchild and reports processTerminationConfirmed false",
  { timeout: 10_000 },
  async (t) => {
    const cwd = await createTestDirectory(t, "eval/drain-timeout");
    const pidFile = join(cwd, "grandchild.pid");
    const script =
      'const { spawn } = require("node:child_process"); const { writeFileSync } = require("node:fs"); ' +
      'const g = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], { cwd: process.argv[2], stdio: ["ignore", 1, 2], detached: true, windowsHide: true }); ' +
      'writeFileSync(process.argv[1], String(g.pid), "utf8"); g.unref(); process.exit(0);';
    setEvalProcessDrainTimeoutForTesting(150);
    let grandchildPid;
    try {
      const controller = new AbortController();
      const running = startEvalProcess(
        { executable: process.execPath, args: ["-e", script, pidFile, process.cwd()], cwd },
        controller.signal,
      );
      grandchildPid = await until(t, async () => {
        try {
          const parsed = Number((await readFile(pidFile, "utf8")).trim());
          return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
        } catch {
          return undefined;
        }
      });
      const started = performance.now();
      const confirmed = await running.cancel();
      const outcome = await running.result;
      const elapsed = performance.now() - started;
      assert.ok(elapsed < 4_000, `cancel must bound pipe drain, took ${elapsed}ms`);
      assert.equal(confirmed, false);
      assert.equal(outcome.processTerminationConfirmed, false);
    } finally {
      setEvalProcessDrainTimeoutForTesting(undefined);
      if (Number.isSafeInteger(grandchildPid) && grandchildPid > 0) {
        try {
          process.kill(grandchildPid, "SIGKILL");
        } catch {
          // Grandchild already exited.
        }
        await until(t, () => {
          try {
            process.kill(grandchildPid, 0);
            return false;
          } catch (error) {
            return error?.code === "ESRCH";
          }
        });
      }
    }
  },
);

test("FileEvalStore.appendEvent does not poison subsequent events or inflate meta counts on failure", async (t) => {
  const dir = await createTestDirectory(t, "eval/store-event-recovery");
  const store = new FileEvalStore({ directory: dir });
  const experimentId = "evt-recovery";
  const release = await store.acquire(experimentId);
  try {
    await store.createPlan(
      createEvalPlan({
        id: experimentId,
        seed: 1,
        repetitions: 1,
        concurrency: 1,
        cases: [
          {
            id: "c1",
            version: "1",
            description: "case",
            input: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
            environment: { id: "env", version: "1" },
            evaluators: [{ id: "ev", version: "1", required: true }],
            limits: {
              prepareTimeoutMs: 1_000,
              executionTimeoutMs: 1_000,
              evaluationTimeoutMs: 1_000,
              cleanupTimeoutMs: 1_000,
              runBudget: {},
            },
          },
        ],
        variants: [{ id: "v1", version: "1", execution: { id: "exec", version: "1" }, configuration: {} }],
      }),
    );

    const badEvent = { id: "bad", scope: "agent", type: "model-call", identities: { runIds: ["x".repeat(70_000)] } };
    const goodEvent = { id: "good", scope: "agent", type: "model-call" };
    const [badResult, goodResult] = await Promise.allSettled([
      store.appendEvent(experimentId, "trial-1", badEvent),
      store.appendEvent(experimentId, "trial-1", goodEvent),
    ]);
    assert.equal(badResult.status, "rejected");
    assert.equal(goodResult.status, "fulfilled");
    const meta = JSON.parse(await readFile(join(dir, experimentId, "events", "trial-1.jsonl.meta.json"), "utf8"));
    assert.equal(meta.count, 1);
  } finally {
    await release();
  }
});

test("validateExperiment rejects duplicate evaluator ids across different versions", () => {
  const registry = new EvalRegistry()
    .registerEnvironment({
      id: "env",
      version: "1",
      capabilities: { independentResources: true, processIsolation: false, protectedEvaluationResources: false },
      async prepare() {
        throw new Error("unused");
      },
    })
    .registerExecution({
      id: "exec",
      version: "1",
      async create() {
        throw new Error("unused");
      },
    })
    .registerEvaluator({
      id: "dup",
      version: "1",
      async evaluate() {
        return { verdict: "passed", checks: [], evidence: [] };
      },
    })
    .registerEvaluator({
      id: "dup",
      version: "2",
      async evaluate() {
        return { verdict: "passed", checks: [], evidence: [] };
      },
    });

  const experiment = {
    id: "dup-eval",
    seed: 1,
    repetitions: 1,
    concurrency: 1,
    cases: [
      {
        id: "c1",
        version: "1",
        description: "case",
        input: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        environment: { id: "env", version: "1" },
        evaluators: [
          { id: "dup", version: "1", required: true },
          { id: "dup", version: "2", required: false },
        ],
        limits: {
          prepareTimeoutMs: 1_000,
          executionTimeoutMs: 1_000,
          evaluationTimeoutMs: 1_000,
          cleanupTimeoutMs: 1_000,
          runBudget: {},
        },
      },
    ],
    variants: [{ id: "v1", version: "1", execution: { id: "exec", version: "1" }, configuration: {} }],
  };
  assert.throws(() => validateExperiment(experiment, registry), /Duplicate evaluator/u);
});

test("evaluateAfterLimit isolates throwing evaluators and keeps state.execution consistent with graded input", async (t) => {
  const dir = await createTestDirectory(t, "eval/evaluate-after-limit-hardening");
  const store = new FileEvalStore({ directory: join(dir, "store") });
  const gradedExecutions = [];
  const cancelGate = Promise.withResolvers();
  const registry = new EvalRegistry()
    .registerEnvironment({
      id: "env",
      version: "1",
      capabilities: { independentResources: true, processIsolation: false, protectedEvaluationResources: false },
      async prepare() {
        return {
          id: "prepared-1",
          capabilities: { independentResources: true, processIsolation: false, protectedEvaluationResources: false },
          executionTarget: { workspacePath: dir },
          async freeze() {
            return { workspacePath: dir, data: {} };
          },
          async dispose() {
            // No-op dispose.
          },
        };
      },
    })
    .registerExecution({
      id: "slow",
      version: "1",
      async create() {
        return {
          async execute() {
            await cancelGate.promise;
            return { status: "cancelled", terminationConfirmed: true, output: { partial: "captured" } };
          },
          async cancel() {
            cancelGate.resolve();
            return { confirmed: true };
          },
          async close() {
            // No-op close.
          },
        };
      },
    })
    .registerEvaluator({
      id: "throws",
      version: "1",
      async evaluate({ execution }) {
        gradedExecutions.push(execution);
        throw new Error("grader crashed");
      },
    })
    .registerEvaluator({
      id: "survives",
      version: "1",
      async evaluate({ execution }) {
        gradedExecutions.push(execution);
        return { verdict: "passed", checks: [{ id: "ok", verdict: "passed" }], evidence: [] };
      },
    });

  const runner = new EvalRunner({ registry, store });
  const report = await runner.run({
    id: "after-limit",
    seed: 1,
    repetitions: 1,
    concurrency: 1,
    evidencePolicy: { maxItems: 16, maxItemBytes: 65_536, maxTrialBytes: 262_144, retainContent: true },
    cases: [
      {
        id: "c1",
        version: "1",
        description: "timeout case",
        input: [{ role: "user", content: [{ type: "text", text: "run" }] }],
        environment: { id: "env", version: "1" },
        evaluateAfterLimit: true,
        evaluators: [
          { id: "throws", version: "1", required: false },
          { id: "survives", version: "1", required: true },
        ],
        limits: {
          prepareTimeoutMs: 1_000,
          executionTimeoutMs: 50,
          evaluationTimeoutMs: 1_000,
          cleanupTimeoutMs: 1_000,
          runBudget: {},
        },
      },
    ],
    variants: [{ id: "v1", version: "1", execution: { id: "slow", version: "1" }, configuration: {} }],
  });

  const trial = report.trials[0];
  assert.equal(trial.executionStatus, "limited");
  assert.equal(trial.infrastructureStatus, "failed");
  assert.equal(trial.evaluations.length, 2, "second evaluator must still run after first throws");
  assert.equal(trial.evaluations.find((entry) => entry.evaluatorId === "throws").result.verdict, "inconclusive");
  assert.equal(trial.evaluations.find((entry) => entry.evaluatorId === "survives").result.verdict, "passed");
  assert.equal(gradedExecutions.length, 2);
  assert.deepEqual(trial.execution, gradedExecutions[0], "persisted state.execution must match what evaluators graded");
  assert.deepEqual(trial.execution.output, { partial: "captured" });
});

test(
  "POSIX startEvalProcess terminates stdio-closed same-PGID background worker on normal exit",
  { skip: process.platform === "win32", timeout: 10_000 },
  async (t) => {
    const cwd = await createTestDirectory(t, "eval/posix-bg-worker-close");
    const pidFile = join(cwd, "worker.pid");
    const script =
      'const { spawn } = require("node:child_process"); const { writeFileSync } = require("node:fs"); ' +
      'const w = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], { stdio: "ignore" }); ' +
      'writeFileSync(process.argv[1], String(w.pid), "utf8"); w.unref(); process.exit(0);';
    let workerPid;
    try {
      const running = startEvalProcess(
        { executable: process.execPath, args: ["-e", script, pidFile], cwd },
        new AbortController().signal,
      );
      const outcome = await running.result;
      workerPid = Number((await readFile(pidFile, "utf8")).trim());
      assert.equal(outcome.exitCode, 0);
      assert.equal(outcome.processTerminationConfirmed, true);
      assert.throws(() => process.kill(workerPid, 0), { code: "ESRCH" });
    } finally {
      if (Number.isSafeInteger(workerPid) && workerPid > 0) {
        try {
          process.kill(workerPid, "SIGKILL");
        } catch {
          // Worker already terminated.
        }
      }
    }
  },
);

test("evaluateAfterLimit marks infrastructureStatus failed when freeze throws", async (t) => {
  const dir = await createTestDirectory(t, "eval/evaluate-after-limit-freeze-fail");
  const store = new FileEvalStore({ directory: join(dir, "store") });
  const cancelGate = Promise.withResolvers();
  const registry = new EvalRegistry()
    .registerEnvironment({
      id: "env",
      version: "1",
      capabilities: { independentResources: true, processIsolation: false, protectedEvaluationResources: false },
      async prepare() {
        return {
          id: "prepared-freeze-fail",
          capabilities: { independentResources: true, processIsolation: false, protectedEvaluationResources: false },
          executionTarget: { workspacePath: dir },
          async freeze() {
            throw new Error("freeze disk failure");
          },
          async dispose() {
            // No-op dispose.
          },
        };
      },
    })
    .registerExecution({
      id: "slow",
      version: "1",
      async create() {
        return {
          async execute() {
            await cancelGate.promise;
            return { status: "cancelled", terminationConfirmed: true };
          },
          async cancel() {
            cancelGate.resolve();
            return { confirmed: true };
          },
          async close() {
            // No-op close.
          },
        };
      },
    })
    .registerEvaluator({
      id: "ev",
      version: "1",
      async evaluate() {
        return { verdict: "passed", checks: [], evidence: [] };
      },
    });
  const runner = new EvalRunner({ registry, store });
  const report = await runner.run({
    id: "after-limit-freeze-fail",
    seed: 1,
    repetitions: 1,
    concurrency: 1,
    cases: [
      {
        id: "c1",
        version: "1",
        description: "freeze failure after limit",
        input: [{ role: "user", content: [{ type: "text", text: "run" }] }],
        environment: { id: "env", version: "1" },
        evaluateAfterLimit: true,
        evaluators: [{ id: "ev", version: "1", required: true }],
        limits: {
          prepareTimeoutMs: 1_000,
          executionTimeoutMs: 50,
          evaluationTimeoutMs: 1_000,
          cleanupTimeoutMs: 1_000,
          runBudget: {},
        },
      },
    ],
    variants: [{ id: "v1", version: "1", execution: { id: "slow", version: "1" }, configuration: {} }],
  });
  const trial = report.trials[0];
  assert.equal(trial.executionStatus, "limited");
  assert.equal(trial.infrastructureStatus, "failed");
});

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import { Scheduler } from "../dist/index.js";
import { SqliteSchedulerStore } from "../dist/sqlite-store.js";
import { job, setup } from "./fixtures/scheduler-setup.mjs";

test("SqliteSchedulerStore durably persists ownership application_id and user_version without dirty journal", async (t) => {
  const dir = await createTestDirectory(t, "scheduler/ownership-stamp");
  const dbPath = join(dir, "scheduler.sqlite");
  const lockPath = `${dbPath}.scheduler-lock.sqlite`;

  const first = SqliteSchedulerStore.open(dbPath);
  assert.throws(() => SqliteSchedulerStore.open(dbPath), /active owner/u);
  first.close();

  assert.equal(existsSync(`${lockPath}-journal`), false, "ownership journal must not linger after close");
  const inspect = new DatabaseSync(lockPath, { readOnly: true });
  try {
    assert.equal(inspect.prepare("PRAGMA application_id").get().application_id, 0x4d41594c);
    assert.equal(inspect.prepare("PRAGMA user_version").get().user_version, 1);
  } finally {
    inspect.close();
  }

  const second = SqliteSchedulerStore.open(dbPath);
  try {
    assert.equal(existsSync(`${lockPath}-journal`), false, "reopen of stamped lock must not create hot journal");
    assert.throws(() => SqliteSchedulerStore.open(dbPath), /active owner/u);
  } finally {
    second.close();
  }
});

test("updateJob re-enabling a past at job within graceMs preserves nextAt without respecifying trigger", async (t) => {
  const { scheduler, host } = await setup(t, "reenable-past-at");
  const pastTime = new Date(Date.now() - 2_000).toISOString();
  const created = await scheduler.createJob(
    job("past-at", { type: "at", time: pastTime }, { enabled: false, misfire: { policy: "latest", graceMs: 60_000 } }),
  );
  assert.equal(created.nextAt, undefined);

  const reenabled = await scheduler.updateJob("past-at", { enabled: true }, created.revision);
  assert.equal(reenabled.nextAt, pastTime);

  const result = await scheduler.tick();
  assert.equal(result.created, 1);
  assert.equal(result.submitted, 1);
  assert.equal(host.tasks().length, 1);
});

test("collectDue reconciles a shifted invalid nextAt instead of fatally faulting the scheduler", async (t) => {
  const { scheduler, store, host } = await setup(t, "reconcile-shifted-nextat");
  const pastDue = new Date(Date.now() - 1_000).toISOString();
  const futureTime = new Date(Date.now() + 60_000).toISOString();
  const shifted = await scheduler.createJob(job("shifted-job", { type: "at", time: futureTime }));
  store.put("jobs", shifted.id, { ...shifted, nextAt: pastDue });

  await scheduler.createJob(job("healthy-job", { type: "at", time: pastDue }));

  const result = await scheduler.tick();
  assert.equal(result.skipped, 1);
  assert.equal(result.submitted, 1);
  assert.equal(host.tasks().length, 1);

  const jobs = await scheduler.listJobs();
  const reconciled = jobs.find((entry) => entry.id === "shifted-job");
  assert.equal(reconciled.nextAt, futureTime);
  const executions = (await scheduler.listExecutions({ jobId: "shifted-job" })).records;
  assert.equal(executions.length, 1);
  assert.equal(executions[0].status, "skipped");
});

test("overlapping manual tick does not re-enable accepting while an in-flight tick fails submission", async (t) => {
  const dir = await createTestDirectory(t, "scheduler/overlapping-tick-halt");
  const store = SqliteSchedulerStore.open(join(dir, "scheduler.sqlite"));
  const secondEntered = Promise.withResolvers();
  const releaseSecond = Promise.withResolvers();
  const submittedJobs = [];
  let calls = 0;
  const scheduler = await Scheduler.open({
    store,
    maxConcurrentSubmissions: 2,
    dispatcher: {
      async submit(request) {
        calls += 1;
        if (calls === 1) throw new Error("dispatcher down");
        if (calls === 2) {
          secondEntered.resolve();
          await releaseSecond.promise;
        }
        submittedJobs.push(request.payload.label);
        return { taskId: `task-${calls}` };
      },
    },
  });
  try {
    const pastDue = new Date(Date.now() - 1_000).toISOString();
    await scheduler.createJob(job("job-1", { type: "at", time: pastDue }));
    await scheduler.createJob(job("job-2", { type: "at", time: pastDue }));

    const firstTick = scheduler.tick();
    await secondEntered.promise;
    // job-1 threw (setting accepting = false) while job-2 keeps firstTick in flight (manualTicks === 1).
    await scheduler.createJob(job("job-3", { type: "at", time: pastDue }));
    const overlapping = await scheduler.tick();
    assert.equal(overlapping.created, 0, "overlapping tick must not re-enable accepting during a failing tick");
    assert.equal(overlapping.submitted, 0);

    releaseSecond.resolve();
    await assert.rejects(firstTick, /dispatcher down/u);
    assert.equal(submittedJobs.includes("job-3"), false);

    // Once all failing ticks settle (manualTicks === 0), a fresh tick recovers cleanly.
    const recovery = await scheduler.tick();
    assert.equal(recovery.created, 1);
    assert.equal(submittedJobs.includes("job-3"), true);
  } finally {
    await scheduler.close();
  }
});

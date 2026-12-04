import assert from "node:assert/strict";
import { appendFile, chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { FatalToolExecutionError, RunCancelledError } from "@sortedyuan/may/core";
import { PermissionExecutorClosedError } from "@sortedyuan/may/permissions";
import { absent, fixture, request } from "./persistent-rules-fixture.mjs";

test("closing or aborting while saving the rule event prevents execution", async (t) => {
  const f = await fixture(t);
  for (const action of ["close", "abort"]) {
    const controller = new AbortController();
    const instance = f.executor();
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    instance.setEventSink(async (event) => {
      await appendFile(join(f.directory, "events.jsonl"), `${JSON.stringify(event)}\n`, "utf8");
      if (event.type === "rule.created") {
        started.resolve();
        await release.promise;
      }
    });
    const pending = await request(instance, f.execution({ context: { signal: controller.signal } }));
    const errorType = action === "close" ? PermissionExecutorClosedError : RunCancelledError;
    const rejected = assert.rejects(pending.result, errorType);
    const resolution = instance.resolve(pending.request.id, "allow-persistent", { createdBy: "local:alice" });
    const resolutionRejected = assert.rejects(resolution, errorType);
    await started.promise;
    if (action === "close") await instance.close("宿主关闭");
    else controller.abort("用户取消");
    release.resolve();
    await resolutionRejected;
    await rejected;
    await absent(f.execution().input.path);
    for (const rule of await f.store.list()) await f.store.revoke(rule.id);
  }
});

test("real store corruption prevents an allowed tool from executing", async (t) => {
  const f = await fixture(t);
  const instance = f.executor();
  await instance.createRule(f.execution(), { decision: "allow", createdBy: "local:alice" });
  await writeFile(f.store.path, "{invalid-json", "utf8");
  await assert.rejects(instance.execute(f.execution()), FatalToolExecutionError);
  await absent(f.execution().input.path);
});

test("a closed rule store prevents pending persistent approval from executing", async (t) => {
  const f = await fixture(t);
  const instance = f.executor();
  const pending = await request(instance, f.execution());
  const rejected = assert.rejects(pending.result, /store is closed/);
  await f.store.close();
  await assert.rejects(
    instance.resolve(pending.request.id, "allow-persistent", { createdBy: "local:alice" }),
    /store is closed/,
  );
  await rejected;
  await absent(f.execution().input.path);
});

test(
  "a readonly Windows rule file prevents persistent approval from executing",
  { skip: process.platform !== "win32" },
  async (t) => {
    const f = await fixture(t);
    const instance = f.executor();
    const pending = await request(instance, f.execution());
    const rejected = assert.rejects(pending.result, /EPERM|EACCES/);
    await chmod(f.store.path, 0o444);
    try {
      await assert.rejects(
        instance.resolve(pending.request.id, "allow-persistent", { createdBy: "local:alice" }),
        /EPERM|EACCES/,
      );
      await rejected;
      await absent(f.execution().input.path);
    } finally {
      await chmod(f.store.path, 0o600);
    }
  },
);

test("rule event persistence failures use actual filesystem errors and prevent execution", async (t) => {
  const f = await fixture(t);
  for (const phase of ["rule.created", "rule.used"]) {
    const instance = f.executor();
    instance.setEventSink(async (event) => {
      if (event.type === phase) {
        await appendFile(join(f.directory, "absent", "events.jsonl"), `${JSON.stringify(event)}\n`, "utf8");
      }
    });
    const pending = await request(instance, f.execution());
    const rejected = assert.rejects(pending.result, /Permission event persistence failed/);
    if (phase === "rule.created") {
      await assert.rejects(
        instance.resolve(pending.request.id, "allow-persistent", { createdBy: "local:alice" }),
        /Permission event persistence failed/,
      );
    } else {
      await instance.resolve(pending.request.id, "allow-persistent", { createdBy: "local:alice" });
    }
    await rejected;
    await absent(f.execution().input.path);
    for (const rule of await f.store.list()) await f.store.revoke(rule.id);
  }
});

test("cancelled request-event persistence completes without exposing a pending request", async (t) => {
  const f = await fixture(t);
  const instance = f.executor();
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const controller = new AbortController();
  instance.setEventSink(async (event) => {
    await appendFile(join(f.directory, "events.jsonl"), `${JSON.stringify(event)}\n`, "utf8");
    if (event.type === "approval.requested") {
      started.resolve();
      await release.promise;
    }
  });
  const result = instance.execute(f.execution({ context: { signal: controller.signal } }));
  const rejected = assert.rejects(result, RunCancelledError);
  await started.promise;
  controller.abort("用户取消");
  await rejected;
  release.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  await instance.close();
  const events = [];
  for await (const event of instance.events) events.push(event.type);
  assert.deepEqual(events, ["approval.cancelled"]);
  await absent(f.execution().input.path);
});

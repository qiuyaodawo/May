import assert from "node:assert/strict";
import test from "node:test";
import { isAbsolute, join, relative, resolve } from "node:path";
import { createTestDirectory, testOutputRoot } from "@sortedyuan/test-support";
import { FileSessionStore } from "@sortedyuan/may/session/file-store";
import { CoordinationRuntime } from "../dist/index.js";
import { FileCoordinationStore } from "../dist/file-store.js";
import { adapter, answer, delegate, policy, task, transfer } from "./handoff-fixture.mjs";

test("handoff crash windows use durable yield and controller identities without replay", async (t) => {
  const parent = resolve(testOutputRoot, "coordination"),
    directory = await createTestDirectory(t, "coordination/handoff");
  const part = relative(parent, resolve(directory));
  assert.ok(!isAbsolute(part) && !part.startsWith("..") && part.startsWith("handoff-"));
  for (const point of [
    "intent",
    "missing-source",
    "transfer-before",
    "transfer-after",
    "dispatch",
    "input",
    "wake-input",
    "missing-wake",
  ]) {
    const disk = new FileCoordinationStore(join(directory, point));
    const sessionDisk = new FileSessionStore(join(directory, `${point}-sessions`));
    let injected = false,
      sourceCalls = 0,
      targetCalls = 0,
      lostSession;
    const sessions = {
      read: (id) => (id === lostSession ? Promise.resolve([]) : sessionDisk.read(id)),
      async append(event) {
        await sessionDisk.append(event);
        if (
          !injected &&
          event.type === "input.submitted" &&
          ((point === "input" && event.inputId.endsWith(":1")) ||
            (point === "wake-input" && event.inputId.endsWith(":2")))
        ) {
          injected = true;
          throw new Error("Lost target input acknowledgement");
        }
      },
    };
    const store = {
      async acquire(id) {
        const journal = await disk.acquire(id);
        return {
          ...journal,
          async commit(snapshot, revision) {
            const work = snapshot.tasks[0];
            const crash =
              !injected &&
              ((["intent", "missing-source"].includes(point) && work.pendingHandoff) ||
                (["transfer-before", "transfer-after"].includes(point) &&
                  work.agent === "target" &&
                  work.status === "queued") ||
                (point === "dispatch" && work.agent === "target" && work.status === "running") ||
                (point === "missing-wake" && work.agent === "target" && work.status === "queued" && work.turn === 2));
            if (crash && point === "transfer-before") {
              injected = true;
              throw new Error("Lost transfer acknowledgement");
            }
            await journal.commit(snapshot, revision);
            if (crash) {
              injected = true;
              throw new Error("Lost transfer acknowledgement");
            }
          },
        };
      },
    };
    const agents = {
      source: adapter(
        sessions,
        () => {
          sourceCalls++;
          return transfer();
        },
        { handoff: true },
      ),
      target: adapter(
        sessions,
        (request) => {
          targetCalls++;
          return ["wake-input", "missing-wake"].includes(point) &&
            request.messages.filter((message) => message.role === "user").length === 1
            ? delegate("child", "worker")
            : answer("Done");
        },
        { delegation: true },
      ),
      worker: adapter(sessions, () => answer("Evidence")),
    };
    const options = { id: point, store, policy, agents };
    const runtime = await CoordinationRuntime.create({
      ...options,
      tasks: [task("work", "source")],
      limits: { maxConcurrent: 1 },
    });
    if (["input", "wake-input"].includes(point))
      assert.equal((await runtime.wait()).tasks[0].status, "recovery-required");
    else await assert.rejects(runtime.wait(), /acknowledgement/);
    await runtime.close();
    if (["missing-source", "missing-wake"].includes(point)) lostSession = runtime.snapshot().tasks[0].sessionId;
    const resumed = await CoordinationRuntime.resume({ ...options, store: disk });
    const state = await resumed.wait();
    await resumed.close();
    assert.equal(injected, true);
    assert.equal(sourceCalls, 1);
    if (["intent", "missing-source"].includes(point)) {
      assert.equal(state.tasks[0].agent, "source");
      assert.equal(targetCalls, 0);
      assert.ok(["failed", "cancelled", "recovery-required"].includes(state.tasks[0].status));
      if (point === "missing-source") assert.equal(state.tasks[0].status, "recovery-required");
    } else {
      assert.equal(state.tasks[0].agent, "target");
      assert.equal(state.tasks[0].handoffs.length, 1);
      assert.equal(
        state.tasks[0].status,
        ["input", "wake-input", "missing-wake"].includes(point) ? "recovery-required" : "completed",
      );
      assert.equal(targetCalls, point === "input" ? 0 : 1);
      const history = await sessionDisk.read(state.tasks[0].sessionId);
      assert.equal(
        history.filter(
          (event) =>
            event.type === "input.submitted" &&
            event.inputId.endsWith(["wake-input", "missing-wake"].includes(point) ? ":2" : ":1"),
        ).length,
        point === "missing-wake" ? 0 : 1,
      );
    }
    if (point === "transfer-after")
      await assert.rejects(
        CoordinationRuntime.resume({
          ...options,
          store: disk,
          agents: { ...agents, source: { ...agents.source, version: "changed" } },
        }),
        /version changed/,
      );
  }
});

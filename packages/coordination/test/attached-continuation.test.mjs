import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import { AgentApplication } from "@sortedyuan/may";
import { OpenAIChatCompletionsModel } from "@sortedyuan/providers/openai-compatible";
import { FileSessionStore } from "@sortedyuan/may/session/file-store";
import { inspectSessionRunOutcome } from "@sortedyuan/may/session";
import { CoordinationRuntime, createAttachedApplicationAgent } from "../dist/index.js";
import { FileCoordinationStore } from "../dist/file-store.js";

for (const [boundary, expected] of [
  ["continuation.submitted", "recovery-required"],
  ["run.cancelled", "cancelled"],
  ["run.failed", "failed"],
]) {
  test(`attached continuation recovers after process exit at ${boundary}`, async (t) => {
    let application;
    let resumed;
    t.after(async () => {
      await resumed?.close();
      await application?.close();
    });
    const directory = await createTestDirectory(t, "coordination/attached-continuation");
    const fixture = fileURLToPath(new URL("./fixtures/attached-continuation-crash.mjs", import.meta.url));
    const child = spawnSync(process.execPath, [fixture, directory, boundary], { encoding: "utf8", timeout: 15000 });
    assert.equal(child.status, 23, child.stderr);
    const store = new FileCoordinationStore(join(directory, "coordination"));
    const interrupted = await store.inspect("attached-recovery");
    assert.equal(interrupted.tasks[0].status, "running");
    assert.equal(interrupted.tasks[0].recoveryVersion, 1);
    const sessions = new FileSessionStore(join(directory, "sessions"));
    const history = await sessions.inspect("attached-root");
    assert.equal(history.at(-1).type, boundary);
    const continuationId = `${interrupted.tasks[0].dispatchId}:0`;
    assert.equal(inspectSessionRunOutcome(history, { continuationId }).status, expected);
    application = await AgentApplication.open({
      session: { sessionId: "attached-root", resume: true, store: sessions },
      runtime: { model: new OpenAIChatCompletionsModel({ apiKey: "unused-during-recovery", model: "gpt-4o" }) },
    });
    const worker = createAttachedApplicationAgent({
      version: "v1",
      mode: "continue",
      attach: () => application,
      read: (sessionId) => sessions.inspect(sessionId),
      submit: () => ({ input: "Continue" }),
    });
    resumed = await CoordinationRuntime.resume({
      id: "attached-recovery",
      store,
      agents: { worker },
      policy: { version: "v1", authorize: () => true },
    });
    assert.equal((await resumed.wait()).tasks[0].status, expected);
    assert.deepEqual(await sessions.inspect("attached-root"), history);
  });
}

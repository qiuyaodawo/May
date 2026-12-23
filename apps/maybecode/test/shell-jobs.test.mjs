import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { createTestDirectory, until } from "@sortedyuan/test-support";
import { MaybeCodeApplication } from "../dist/application.js";
import { createCodingPermissionPolicy } from "../dist/policy.js";

test("shell_job asks for each command and only allows control of existing jobs under the default policy", async () => {
  const tool = { name: "shell_job", permissionVersion: "shell-job-v1" };
  const check = { tool, input: { action: "start", command: "echo hello" } };
  const policy = createCodingPermissionPolicy();
  assert.deepEqual(await policy(check), { decision: "ask", grantKey: "shell_job:echo hello" });
  assert.equal(await createCodingPermissionPolicy({ readOnly: true })(check), "deny");
  const plan = createCodingPermissionPolicy({ workspace: process.cwd(), planPath: () => "plan.md" });
  assert.equal((await plan(check)).decision, "deny");
  for (const action of ["poll", "stop"]) {
    const input = { action, jobId: "id" };
    assert.equal(await policy({ tool, input }), "allow");
    assert.equal(await policy({ tool: { name: "shell_job" }, input }), "ask");
  }
});

for (const outcome of ["completed", "failed"]) {
  test(`MaybeCode polls a background command across model calls and reaps it when a Run is ${outcome}`, async (t) => {
    const workspace = await createTestDirectory(t, "shell-job-run");
    let step = 0;
    let pid;
    const model = {
      async *stream(request) {
        step++;
        const call = (id, input) => ({
          type: "response.completed",
          message: { role: "assistant", content: [], toolCalls: [{ id, name: "shell_job", input }] },
        });
        if (step === 1) {
          assert.ok(request.tools.some((tool) => tool.name === "shell_job"));
          yield call("start", {
            action: "start",
            command: `node -e "require('node:fs').writeFileSync('job-pid', String(process.pid));setInterval(()=>{},1000)"`,
          });
          return;
        }
        const message = request.messages.findLast((entry) => entry.role === "tool");
        assert.equal(message.content[0].value?.status, "running", JSON.stringify(message));
        if (step === 2) {
          await until(t, async () => {
            try {
              pid = Number(await readFile(join(workspace, "job-pid"), "utf8"));
              return pid > 0;
            } catch (error) {
              if (error.code === "ENOENT") return false;
              throw error;
            }
          });
          yield call("poll", { action: "poll", jobId: message.content[0].value.jobId, waitMs: 1 });
          return;
        }
        process.kill(pid, 0);
        if (outcome === "failed") throw new Error("model failure after poll");
        yield { type: "response.completed", message: { role: "assistant", content: [{ type: "text", text: "done" }] } };
      },
    };
    const app = await MaybeCodeApplication.open({
      workspace,
      session: { store: new InMemorySessionStore() },
      runtime: { model },
      plugins: { skills: false, subagents: false },
      permissions: { permissionModeSource: () => "yolo" },
      tracing: { requestRecording: "off" },
    });
    t.after(() => app.close());
    const run = await app.submit({ input: "start a job" });
    if (outcome === "failed") await assert.rejects(run.result, /model failure after poll/u);
    else await run.result;
    assert.equal(step, 3);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  });
}

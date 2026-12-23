import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createShellJobTool, createShellTool, openCodingExecutionEnvironment } from "../dist/index.js";
import { assertErrorCode, createWorkspace, executeTool } from "./helpers.mjs";
import { until } from "@sortedyuan/test-support";

const profile = {
  kind: "custom",
  displayName: "Node",
  executable: process.execPath,
  args: (command) => ["-e", command],
};

async function setup(t, options = {}) {
  const cwd = await createWorkspace(t);
  const execution = await openCodingExecutionEnvironment({ workspace: cwd, isolation: { mode: "host" } });
  const tool = createShellJobTool({ cwd, execution, profile, ...options });
  t.after(async () => {
    try {
      await tool.close();
    } finally {
      await execution.close();
    }
  });
  return { tool, cwd };
}

async function waitForOutput(t, tool, jobId) {
  let text = "";
  await until(t, async () => {
    const result = await executeTool(tool, { action: "poll", jobId });
    text += result.stdout;
    return text.includes("\n");
  });
  return text.trim();
}

test("jobs return before process exit, read incremental Unicode output and bound both channels", async (t) => {
  const { tool, cwd } = await setup(t, { maxOutputBytes: 8 });
  const { jobId, status } = await executeTool(tool, {
    action: "start",
    command: `
 process.stdout.write("ready\\n");
 const timer=setInterval(()=>{
   if(!require('node:fs').existsSync('go'))return;
   clearInterval(timer);
   process.stdout.write("abcdef中文");
   process.stderr.write("123456789");
   process.exitCode=7;
 },25)`,
  });
  assert.equal(status, "running");
  assert.equal(await waitForOutput(t, tool, jobId), "ready");
  const poll = await executeTool(tool, { action: "poll", jobId, waitMs: 1 });
  assert.equal(poll.stdout, "");
  assert.equal(poll.status, "running");
  if (process.platform === "linux" && poll.residentBytes !== undefined) {
    assert.ok(poll.residentBytes > 0);
    assert.ok(poll.cpuSeconds >= 0);
  }
  await writeFile(join(cwd, "go"), "");
  const done = await executeTool(tool, { action: "poll", jobId, waitMs: 20000 });
  assert.equal(done.status, "exited");
  assert.equal(done.exitCode, 7);
  assert.equal(done.stdout, "ef中文");
  assert.equal(done.stdoutBytes, 18);
  assert.equal(done.stderr, "23456789");
  assert.equal(done.stderrBytes, 9);
  assert.ok(done.elapsedMs > 0 && done.stdoutTruncated && done.stderrTruncated);
  assert.equal((await executeTool(tool, { action: "poll", jobId })).stderr, "");
});

test("job cancellation, stop and Run cleanup all await shutdown of the process tree", async (t) => {
  const { tool } = await setup(t);
  for (const action of ["cancel", "stop", "close"]) {
    const ac = new AbortController();
    const { jobId } = await executeTool(
      tool,
      {
        action: "start",
        command: `
 const child=require("node:child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"]);
 child.once('spawn',()=>console.log(child.pid)); setInterval(()=>{},1000);`,
      },
      ac.signal,
    );
    const pid = Number(await waitForOutput(t, tool, jobId));
    assert.ok(pid > 0);
    await assert.rejects(
      tool.execute({ action: "stop", jobId }, { runId: "other", signal: new AbortController().signal }),
      assertErrorCode("CODING_TOOL_INVALID_INPUT"),
    );
    if (action === "cancel") ac.abort();
    if (action === "close") await tool.closeRun("run_test");
    else {
      const stopped = await executeTool(tool, { action: "stop", jobId });
      assert.equal(stopped.status, "stopped");
    }
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  }
  await assert.rejects(
    executeTool(tool, { action: "poll", jobId: "unknown" }),
    assertErrorCode("CODING_TOOL_INVALID_INPUT"),
  );
});

test("timeout retains observed output for jobs and foreground commands", async (t) => {
  const { tool, cwd } = await setup(t);
  const command = "console.log('important');setInterval(()=>{},1000)";
  const { jobId } = await executeTool(tool, { action: "start", command, timeoutMs: 5000 });
  const done = await executeTool(tool, { action: "poll", jobId, waitMs: 20000 });
  assert.equal(done.status, "timed-out");
  assert.match(done.stdout, /important/u);
  await assert.rejects(
    executeTool(createShellTool({ cwd, profile }), { command, timeoutMs: 5000 }),
    (error) => error.code === "CODING_TOOL_COMMAND_TIMEOUT" && error.message.includes("important"),
  );
});

test("jobs enforce command authorization, action fields, durations and capacity", async (t) => {
  const { tool } = await setup(t, { profile: undefined, authorizeCommand: () => false });
  await assert.rejects(
    executeTool(tool, { action: "start", command: "echo denied" }),
    assertErrorCode("CODING_TOOL_COMMAND_DENIED"),
  );
  for (const input of [
    { action: "poll", jobId: "x", command: "unexpected" },
    { action: "stop", jobId: "x", timeoutMs: 5 },
    { action: "poll", jobId: "x", waitMs: 60001 },
    { action: "start", command: "echo", timeoutMs: 600001 },
    { action: "start", command: "echo", jobId: "x" },
  ])
    assert.throws(() => tool.parse(input), assertErrorCode("CODING_TOOL_INVALID_INPUT"));
  const { tool: jobs } = await setup(t);
  const start = () => executeTool(jobs, { action: "start", command: "setInterval(()=>{},1000)" });
  await Promise.all([start(), start(), start(), start()]);
  await assert.rejects(start(), assertErrorCode("CODING_TOOL_COMMAND_FAILED"));
  await jobs.close();
  await assert.rejects(start(), assertErrorCode("CODING_EXECUTION_CLOSED"));
});

test("Run cleanup prevents a late authorization from launching a job", async (t) => {
  const asked = Promise.withResolvers();
  const approval = Promise.withResolvers();
  const { tool } = await setup(t, {
    profile: undefined,
    authorizeCommand() {
      asked.resolve();
      return approval.promise;
    },
  });
  const pending = executeTool(tool, { action: "start", command: "echo delayed" });
  await asked.promise;
  await tool.closeRun("run_test");
  approval.resolve(true);
  await assert.rejects(pending, assertErrorCode("CODING_EXECUTION_CLOSED"));
});

test("noninteractive jobs receive stdin EOF and a cancelled poll leaves the next output available", async (t) => {
  const { tool, cwd } = await setup(t);
  const { jobId } = await executeTool(tool, {
    action: "start",
    command: `
    process.stdin.resume();
    process.stdin.on("end", () => {
      const data=Buffer.from("中");
      process.stdout.write(Buffer.concat([Buffer.from("ok\\n"), data.subarray(0,1)]));
      const timer=setInterval(()=>{
        if (!require("node:fs").existsSync("go")) return;
        clearInterval(timer);
        process.stdout.write(data.subarray(1));
      },25);
    });`,
  });
  assert.equal(await waitForOutput(t, tool, jobId), "ok");
  const ac = new AbortController();
  const poll = executeTool(tool, { action: "poll", jobId, waitMs: 20000 }, ac.signal);
  ac.abort();
  await assert.rejects(poll, { name: "AbortError" });
  await writeFile(join(cwd, "go"), "");
  const result = await executeTool(tool, { action: "poll", jobId, waitMs: 20000 });
  assert.equal(result.status, "exited");
  assert.equal(result.stdout, "中");
});

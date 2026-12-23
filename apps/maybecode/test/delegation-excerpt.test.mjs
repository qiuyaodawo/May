import assert from "node:assert/strict";
import test from "node:test";
import { renderDelegationTask, formatDelegationTree, formatDelegationRequests } from "../dist/delegation-commands.js";

test("任务通知、请求通知和查询显示状态字段", () => {
  const task = {
    id: "request",
    role: "main",
    depth: 1,
    status: "completed",
    output: "### Commands\n\n**read** `file.ts`\n\n| Command | Result |\n| --- | --- |\n| read | ok |",
  };
  const state = { requestId: "excerpt", status: "completed", tasks: [task] };
  for (const text of [renderDelegationTask(task), formatDelegationTree(state), formatDelegationRequests([state])]) {
    assert.ok(text.includes("request [main] completed"));
    assert.doesNotMatch(text, /result:|Commands|file.ts/u);
  }
  assert.doesNotMatch(renderDelegationTask({ ...task, output: "\n\n" }), /result:/u);
  const long = renderDelegationTask({
    ...task,
    depth: 2,
    parentTaskId: "request",
    output: "**" + "字".repeat(401) + "**",
  });
  assert.equal(long, "  request [main] completed parent request");
});

test("任务通知与查询只显示一次累计用量和未验证的进度", () => {
  const task = {
    id: "check",
    role: "worker",
    depth: 2,
    parentTaskId: "request",
    status: "running",
    usage: { totalTokens: 10 },
    accounting: { modelCalls: 3, totalTokens: 120, usageComplete: true, costUsd: 0.0042 },
    progress: "Checked\r\nnotes.md\t\u001b[31mA\u0007\u009b\u202e\u2066\u2028B",
  };
  const state = { requestId: "review", status: "running", tasks: [task] };
  for (const text of [renderDelegationTask(task), formatDelegationTree(state), formatDelegationRequests([state])]) {
    assert.match(text, /3 model calls, 120 tokens \$0\.0042/u);
    assert.doesNotMatch(text, /10 tokens|usage incomplete/u);
    assert.match(text, /Unverified child progress: Checked notes\.md .*A.* B/u);
    const line = text.split("\n").find((entry) => entry.includes("[worker]"));
    assert.match(line, /Unverified child progress: .* B$/u);
    assert.doesNotMatch(line, /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u);
  }
  const failed = renderDelegationTask({
    ...task,
    status: "failed",
    detail: `Stopped\nUnverified child progress: ${task.progress}\nHost record: changed notes.md`,
    accounting: { modelCalls: 1, totalTokens: 64, usageComplete: false },
  });
  assert.match(failed, /1 model call, 64 tokens \(usage incomplete\)/u);
  assert.doesNotMatch(failed, /\$|[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u);
  assert.equal(failed.match(/Unverified child progress/gu)?.length, 1);
  assert.match(failed, /Host record: changed notes\.md/u);
  assert.equal(
    renderDelegationTask({ ...task, progress: undefined, accounting: undefined }),
    "  check [worker] running parent request 10 tokens",
  );
});

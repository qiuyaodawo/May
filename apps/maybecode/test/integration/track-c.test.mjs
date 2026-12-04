import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createTestDirectory, until } from "@sortedyuan/test-support";
import { openConfiguredMaybeCode } from "../../dist/index.js";
import { executeMaybeCodeSlashCommand } from "../../dist/slash-command-execution.js";

const live = { skip: process.env.MAY_TRACK_C_LIVE !== "1" };

test("live MaybeCode drains follow-ups, answers aside, and restores the session mode", live, async (t) => {
  const workspace = await createTestDirectory(t, "track-c-live");
  const dataDirectory = await createTestDirectory(t, "track-c-history");
  const options = { workspace, dataDirectory, git: false, mcp: false, subagents: false };
  const app = await openConfiguredMaybeCode(options);
  const drain = (async () => {
    for await (const event of app.events) {
      if (event.type === "permission.event" && event.event.type === "approval.requested") {
        await app.resolveApproval(event.event.request.id, "deny");
      }
    }
  })();
  try {
    const input = "Respond with the word avocado and use no tools.";
    const first = "Respond with the word apple and use no tools.";
    const second = "Respond with the word banana and use no tools.";
    const run = await app.submit({ input });
    app.followUps.enqueueFollowUp(first);
    app.followUps.enqueueFollowUp(second);
    await run.result;
    await until(
      t,
      async () =>
        !app.isRunning && (await app.history()).filter((event) => event.type === "run.completed").length === 3,
    );
    const inputs = (await app.history())
      .filter((event) => event.type === "input.submitted")
      .map((event) => event.message.content.map((part) => part.text).join(""));
    assert.deepEqual(inputs, [input, first, second]);
    const history = await app.history();
    const answer = await executeMaybeCodeSlashCommand(
      "/btw Which word did I request in my first message? Reply with only the word.",
      app,
    );
    assert.equal(answer.type, "display");
    assert.match(answer.text, /avocado/iu);
    assert.deepEqual(await app.history(), history);
    await executeMaybeCodeSlashCommand("/plan on", app);
    assert.equal(app.agentMode, "plan");
    const sessionId = app.sessionId;
    await app.close();
    await drain;
    const resumed = await openConfiguredMaybeCode({ ...options, sessionId });
    try {
      assert.equal(resumed.agentMode, "plan");
      assert.match(resumed.instructions.effective, /You are in plan mode/u);
      await executeMaybeCodeSlashCommand("/plan exit", resumed);
      assert.equal(resumed.agentMode, "build");
    } finally {
      await resumed.close();
    }
  } finally {
    await app.close();
    await drain;
  }
});

test("ACP opens, streams, loads and cancels a real session", live, async (t) => {
  const workspace = await createTestDirectory(t, "track-c-acp");
  await writeFile(join(workspace, "context.txt"), "MAYC_TRACK_C_ACP");
  const bin = fileURLToPath(new URL("../../dist/bin.js", import.meta.url));
  const child = spawn(process.execPath, [bin, "acp", "--workspace", workspace], { cwd: workspace });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await exited;
  });
  const frames = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const received = [];
  const responses = new Map();
  const send = (method, params, id) => {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n");
  };
  const result = async (id) => {
    while (!responses.has(id)) {
      const frame = await frames.next();
      assert.equal(frame.done, false);
      const message = JSON.parse(frame.value);
      assert.equal(message.jsonrpc, "2.0");
      if (message.id === undefined) received.push(message);
      else responses.set(message.id, message);
    }
    const message = responses.get(id);
    responses.delete(id);
    assert.equal(message.error, undefined, JSON.stringify(message.error));
    return message.result;
  };
  send("initialize", { protocolVersion: 1 }, 1);
  assert.equal((await result(1)).protocolVersion, 1);
  send("session/new", { cwd: workspace, mcpServers: [] }, 2);
  const { sessionId } = await result(2);
  send("session/set_mode", { sessionId, modeId: "plan" }, 3);
  await result(3);
  assert.ok(received.some(({ params }) => params?.update?.sessionUpdate === "current_mode_update"));
  const prompt = [{ type: "text", text: "Use the read tool for context.txt and reply with its complete content." }];
  send("session/prompt", { sessionId, prompt }, 4);
  assert.equal((await result(4)).stopReason, "end_turn");
  const updates = received.flatMap(({ params }) => (params?.update ? [params.update] : []));
  assert.ok(updates.some((update) => update.sessionUpdate === "tool_call" && update.title === "read"));
  assert.ok(updates.some((update) => update.sessionUpdate === "tool_call_update" && update.status === "completed"));
  assert.match(
    updates
      .filter((update) => update.sessionUpdate === "agent_message_chunk")
      .map((update) => update.content.text)
      .join(""),
    /MAYC_TRACK_C_ACP/u,
  );
  send("session/load", { sessionId, cwd: workspace, mcpServers: [] }, 5);
  assert.equal((await result(5)).modes.currentModeId, "plan");
  assert.ok(received.some(({ params }) => params?.update?.sessionUpdate === "user_message_chunk"));
  send("_session/steering", { sessionId, prompt }, 6);
  assert.equal((await result(6)).outcome, "promptRequired");
  send("session/prompt", { sessionId, prompt }, 7);
  send("_session/steering", { sessionId, prompt }, 8);
  assert.equal((await result(8)).outcome, "injected");
  send("session/cancel", { sessionId });
  assert.equal((await result(7)).stopReason, "cancelled");
  child.stdin.end();
  assert.deepEqual(await exited, [0, null]);
});

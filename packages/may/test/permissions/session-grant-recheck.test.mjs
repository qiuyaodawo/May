import assert from "node:assert/strict";
import test from "node:test";

import {
  InMemoryPermissionRuleStore,
  PermissionDeniedError,
  PermissionToolExecutor,
} from "@sortedyuan/may/permissions";

function createExecution(options = {}) {
  const controller = new AbortController();
  return {
    tool: {
      name: "bash",
      description: "Run command",
      inputSchema: { type: "object" },
      execute: options.execute ?? (async () => "executed"),
    },
    input: { command: "pwd" },
    context: {
      runId: "run_1",
      step: 1,
      toolCallId: "call_1",
      idempotencyKey: "run_1:1:call_1",
      signal: options.signal ?? controller.signal,
      report() {},
    },
  };
}

test("CORE-3: allow-session rechecks policy and persistent deny rules in resolve without leaking session grants", async () => {
  for (const mode of ["deny", "requireApproval", "scope", "denyRule"]) {
    const store = new InMemoryPermissionRuleStore();
    let changed = false;
    const executor = new PermissionToolExecutor({
      ruleStore: store,
      policy() {
        if (changed && mode === "deny") return "deny";
        return {
          decision: "ask",
          grantKey: "bash:pwd",
          requireApproval: changed && mode === "requireApproval",
          persistent: {
            scopeId: changed && mode === "scope" ? "other-scope" : "scope-a",
            description: "Run pwd",
          },
        };
      },
    });
    const events = [];
    const iterator = executor.events[Symbol.asyncIterator]();
    const first = executor.execute(createExecution());
    const requested = (await iterator.next()).value;
    assert.equal(requested.type, "approval.requested");

    if (mode === "denyRule") {
      await executor.createRule(createExecution(), { decision: "deny", createdBy: "local:admin" });
    } else {
      changed = true;
    }

    const firstRejected = assert.rejects(first, PermissionDeniedError);
    await assert.rejects(executor.resolve(requested.request.id, "allow-session"), PermissionDeniedError);
    await firstRejected;

    // Revert policy/rule and verify NO session grant leaked: next execute must ask again.
    changed = false;
    if (mode === "denyRule") {
      for (const rule of await store.list()) await executor.revokeRule(rule.id);
    }

    const second = executor.execute(createExecution());
    let nextEvent = (await iterator.next()).value;
    while (nextEvent.type !== "approval.requested") {
      events.push(nextEvent);
      nextEvent = (await iterator.next()).value;
    }
    assert.equal(
      events.some((event) => event.type === "approval.resolved"),
      false,
    );
    assert.equal(nextEvent.type, "approval.requested");
    await executor.resolve(nextEvent.request.id, "allow");
    assert.equal(await second, "executed");
    await executor.close();
  }
});

test("CORE-3: allow-session does not leak a session grant if post-resolve recheckApproval rejects", async () => {
  let flipOnSink = false;
  let denyNow = false;
  const executor = new PermissionToolExecutor({
    policy() {
      if (denyNow) return "deny";
      return { decision: "ask", grantKey: "bash:pwd" };
    },
  });
  executor.setEventSink(async (event) => {
    if (event.type === "approval.resolved" && flipOnSink) {
      denyNow = true;
    }
  });
  const iterator = executor.events[Symbol.asyncIterator]();
  const first = executor.execute(createExecution());
  const requested = (await iterator.next()).value;
  flipOnSink = true;

  const firstRejected = assert.rejects(first, PermissionDeniedError);
  assert.equal(await executor.resolve(requested.request.id, "allow-session"), true);
  await firstRejected;
  assert.equal((await iterator.next()).value.type, "approval.resolved");

  // Restore ask policy: if sessionGrants had been mutated before recheckApproval, this would bypass approval.
  denyNow = false;
  flipOnSink = false;
  const second = executor.execute(createExecution());
  const secondRequested = (await iterator.next()).value;
  assert.equal(secondRequested.type, "approval.requested");
  await executor.resolve(secondRequested.request.id, "allow");
  assert.equal(await second, "executed");
  await executor.close();
});

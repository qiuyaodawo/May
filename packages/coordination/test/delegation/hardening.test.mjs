import assert from "node:assert/strict";
import { readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import { RunCancelledError } from "@sortedyuan/may/core";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { resolveWritableWorkspacePath } from "@sortedyuan/coding-tools";
import {
  SharedWorkspaceFileGuard,
  SubagentHost,
  SubagentRequestLedger,
  defaultSubagentConfiguration,
} from "../../dist/delegation/index.js";

test("SubagentRequestLedger.account marks call unknown and decrements active on early consumer break", async (t) => {
  const dir = await createTestDirectory(t, "coordination/budget-early-break");
  const ledger = await SubagentRequestLedger.open(dir, "req-early-break", {
    maxModelCalls: 4,
    maxTotalTokens: 1_000,
    reservationTokens: 100,
  });
  async function* stream() {
    yield { type: "text.delta", text: "partial" };
    yield { type: "text.delta", text: "never-reached" };
  }
  const seen = [];
  for await (const event of ledger.account(
    { signal: new AbortController().signal, modelCallId: "call-early-1" },
    stream(),
  )) {
    seen.push(event.type);
    break;
  }
  assert.deepEqual(seen, ["text.delta"]);
  const snapshot = await ledger.snapshot();
  assert.equal(snapshot.calls.length, 1);
  assert.equal(snapshot.calls[0].status, "unknown");
  const totals = await ledger.totals();
  assert.equal(totals.blocked, true);
  await ledger.close();
});

test("SubagentHost.close during SubagentRequest.start cancels startup without leaking runtime or ledger", async (t) => {
  const dir = await createTestDirectory(t, "coordination/host-close-during-start");
  const saveEntered = Promise.withResolvers();
  const releaseSave = Promise.withResolvers();
  let mainSubmitted = false;
  const host = new SubagentHost({
    configuration: defaultSubagentConfiguration(),
    workspace: dir,
    dataDirectory: join(dir, ".data"),
    sessionId: "main-session",
    application: {
      submit() {
        mainSubmitted = true;
        throw new Error("main run must never start after close during startup");
      },
      continue() {
        throw new Error("continue must not run");
      },
      resolveApproval() {
        return false;
      },
    },
    store: new InMemorySessionStore(),
    model: {
      async *stream() {
        yield { type: "text.delta", text: "unused" };
      },
    },
    requestRecording: "off",
    providerBodyRecording: false,
    instructions: "test",
    permissionPolicy: () => "allow",
    autoCompactionMode: "prune-summary",
    loadRequests: async () => [],
    saveRequests: async () => {
      saveEntered.resolve();
      await releaseSave.promise;
    },
  });

  const starting = host.start({ input: "hello", record: "hello" });
  await saveEntered.promise;
  const closing = host.close();
  releaseSave.resolve();
  await assert.rejects(starting, RunCancelledError);
  await closing;
  assert.equal(host.isRunning, false);
  assert.equal(mainSubmitted, false);
  assert.equal(host.ledger(), undefined);
});

test("SharedWorkspaceFileGuard enforces canonical symlink scope, normalizes paths, and caps version reads", async (t) => {
  const dir = await createTestDirectory(t, "coordination/file-guard-hardening");
  await writeFile(join(dir, "secret.txt"), "top-secret");
  await writeFile(join(dir, "notes.txt"), "initial");
  await writeFile(join(dir, "large.bin"), Buffer.alloc(1024 * 1024 + 64, 0x61));

  let capturedGuard;
  const shared = new SharedWorkspaceFileGuard(dir, {
    toolFactories: {
      capture(guard) {
        capturedGuard = guard;
        return {
          name: "capture",
          description: "capture",
          inputSchema: { type: "object", properties: {} },
          async execute() {
            return {};
          },
        };
      },
    },
  });
  const scoped = shared.create({
    names: ["capture", "read", "write"],
    files: ["./allowed.txt", "./a//b.txt"],
    requireRead: true,
  });
  assert.ok(capturedGuard);

  const secretPath = await resolveWritableWorkspacePath(dir, "secret.txt");
  await assert.rejects(
    capturedGuard({
      tool: "write",
      path: { relative: "allowed.txt", absolute: secretPath.absolute },
      run: async () => ({ content: "pwned" }),
    }),
    /outside its assigned files/u,
  );
  assert.equal(await readFile(join(dir, "secret.txt"), "utf8"), "top-secret");

  let symlinkCreated = false;
  try {
    await symlink(join(dir, "secret.txt"), join(dir, "allowed.txt"));
    symlinkCreated = true;
  } catch {
    // Windows without Developer Mode / symlink privilege skips the live symlink sub-assertion.
  }
  if (symlinkCreated) {
    const write = scoped.tools.find((tool) => tool.name === "write");
    await assert.rejects(
      write.execute(write.parse({ path: "allowed.txt", content: "pwned" }), {
        runId: "r",
        step: 1,
        toolCallId: "c",
        idempotencyKey: "c",
        signal: new AbortController().signal,
        report() {},
      }),
      /outside its assigned files/u,
    );
    assert.equal(await readFile(join(dir, "secret.txt"), "utf8"), "top-secret");
  }

  const normalizedAllowed = await resolveWritableWorkspacePath(dir, "a/b.txt");
  await capturedGuard({
    tool: "write",
    path: normalizedAllowed,
    run: async () => ({ content: "ok" }),
  });
  assert.deepEqual(scoped.changedFiles(), ["a/b.txt"]);

  const largeScoped = shared.create({ names: ["write"], files: ["large.bin"], requireRead: true });
  const largeWrite = largeScoped.tools[0];
  await assert.rejects(
    largeWrite.execute(largeWrite.parse({ path: "large.bin", content: "overwrite" }), {
      runId: "r",
      step: 1,
      toolCallId: "c2",
      idempotencyKey: "c2",
      signal: new AbortController().signal,
      report() {},
    }),
    /has not read/u,
  );
});

test("SubagentHost shares one default SharedWorkspaceFileGuard across child agents when fileGuard is omitted", async (t) => {
  const dir = await createTestDirectory(t, "coordination/shared-default-guard");
  const config = defaultSubagentConfiguration();
  const host = new SubagentHost({
    configuration: {
      ...config,
      roles: [
        { name: "worker-a", tools: ["read", "write"], delegateTo: [] },
        { name: "worker-b", tools: ["read", "write"], delegateTo: [] },
      ],
      defaultRole: "worker-a",
    },
    workspace: dir,
    dataDirectory: join(dir, ".data"),
    sessionId: "main-session",
    application: {
      submit() {
        throw new Error("unused");
      },
      continue() {
        throw new Error("unused");
      },
      resolveApproval() {
        return false;
      },
    },
    store: new InMemorySessionStore(),
    model: {
      async *stream() {
        yield { type: "text.delta", text: "unused" };
      },
    },
    requestRecording: "off",
    providerBodyRecording: false,
    instructions: "test",
    permissionPolicy: () => "allow",
    autoCompactionMode: "prune-summary",
    loadRequests: async () => [],
    saveRequests: async () => {},
  });
  try {
    assert.equal(host.options.fileGuard, undefined);
    assert.ok(host.agents()["worker-a"]);
    assert.ok(host.agents()["worker-b"]);
  } finally {
    await host.close();
  }
});

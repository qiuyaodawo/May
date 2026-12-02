import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createTestDirectory, until } from "@sortedyuan/test-support";
import { openCodingExecutionEnvironment } from "../dist/execution.js";
import {
  parseProcessGroupMembers,
  runBoundedCommand,
  terminateDetachedChildProcess,
  terminateHostProcess,
  waitForProcessGroupExit,
} from "../dist/process-termination.js";

function errnoError(code) {
  return Object.assign(new Error(`kill ${code}`), { code });
}

test("parseProcessGroupMembers filters matching PGIDs and preserves stat flags", () => {
  const sample = [
    "  100   100 Ss",
    "  412   412 Z",
    "  413   412 S+",
    "  414   412 SE",
    "  500   500 R",
    "invalid line",
    "",
  ].join("\n");

  assert.deepEqual(parseProcessGroupMembers(sample, 412), [
    { pid: 412, stat: "Z" },
    { pid: 413, stat: "S+" },
    { pid: 414, stat: "SE" },
  ]);
  assert.deepEqual(parseProcessGroupMembers(sample, 999), []);
});

test("macOS terminateHostProcess returns immediately on EPERM when process group has already exited", async () => {
  const killed = [];
  let waited = false;
  await terminateHostProcess(412, 1_000, {
    platform: "darwin",
    kill(targetPid, signal) {
      killed.push([targetPid, signal]);
      throw errnoError("EPERM");
    },
    async runCommand(command, args) {
      assert.equal(command, "/bin/ps");
      assert.deepEqual(args, ["-A", "-o", "pid=,pgid=,stat="]);
      return "  100   100 Ss\n  500   500 S\n";
    },
    async waitForExit() {
      waited = true;
    },
  });

  assert.deepEqual(killed, [[-412, "SIGKILL"]]);
  assert.equal(waited, false);
});

test("macOS terminateHostProcess kills live members on EPERM, skips zombies, and waits for exit", async () => {
  const killed = [];
  const waitCalls = [];
  await terminateHostProcess(412, 1_000, {
    platform: "darwin",
    kill(targetPid, signal) {
      killed.push([targetPid, signal]);
      if (targetPid === -412) throw errnoError("EPERM");
      if (targetPid === 414) throw errnoError("ESRCH");
      if (targetPid === 415) throw errnoError("EPERM");
    },
    async runCommand() {
      return ["  412   412 Z", "  413   412 S", "  414   412 R", "  415   412 SE", "  900   900 Ss"].join("\n");
    },
    async waitForExit(pid, options) {
      waitCalls.push({ pid, timeoutMs: options?.timeoutMs });
    },
  });

  assert.deepEqual(killed, [
    [-412, "SIGKILL"],
    [413, "SIGKILL"],
    [414, "SIGKILL"],
    [415, "SIGKILL"],
  ]);
  assert.equal(waitCalls.length, 1);
  assert.equal(waitCalls[0].pid, 412);
  assert.ok(waitCalls[0].timeoutMs > 0 && waitCalls[0].timeoutMs <= 1_000);
});

test("macOS terminateHostProcess rethrows real EPERM for live unauthorized members", async () => {
  let waited = false;
  await assert.rejects(
    terminateHostProcess(412, 1_000, {
      platform: "darwin",
      kill() {
        throw errnoError("EPERM");
      },
      async runCommand() {
        return "  412   412 Ss\n";
      },
      async waitForExit() {
        waited = true;
      },
    }),
    { code: "EPERM" },
  );
  assert.equal(waited, false);
});

test("Linux terminateHostProcess rethrows EPERM without probing /bin/ps", async () => {
  let probed = false;
  await assert.rejects(
    terminateHostProcess(412, 1_000, {
      platform: "linux",
      kill() {
        throw errnoError("EPERM");
      },
      async runCommand() {
        probed = true;
        return "";
      },
    }),
    { code: "EPERM" },
  );
  assert.equal(probed, false);
});

test(
  "macOS terminateHostProcess still rejects with EPERM on a real unauthorized process group",
  { skip: process.platform !== "darwin" || process.getuid?.() === 0, timeout: 10_000 },
  async () => {
    const output = await runBoundedCommand("/bin/ps", ["-A", "-o", "uid=,pgid=,stat="], 2_000);
    let rootPgid;
    for (const line of output.split(/\r?\n/u)) {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/u.exec(line);
      if (!match) continue;
      const uid = Number(match[1]);
      const pgid = Number(match[2]);
      const stat = match[3];
      if (uid !== 0 || pgid <= 1 || stat.startsWith("Z") || stat.includes("E")) continue;
      try {
        process.kill(-pgid, 0);
      } catch (error) {
        if (error && error.code === "EPERM") {
          rootPgid = pgid;
          break;
        }
      }
    }
    assert.ok(rootPgid !== undefined, "expected a real root-owned live process group returning EPERM on macOS");

    await assert.rejects(terminateHostProcess(rootPgid, 500), { code: "EPERM" });
  },
);

test("macOS terminateHostProcess catches fork race via real waitForProcessGroupExit polling", async () => {
  const killed = [];
  let psCalls = 0;
  await terminateHostProcess(412, 1_000, {
    platform: "darwin",
    kill(targetPid, signal) {
      killed.push([targetPid, signal]);
      if (targetPid === -412) throw errnoError("EPERM");
    },
    async runCommand() {
      psCalls += 1;
      if (psCalls === 1) return ["  412   412 Z", "  413   412 S"].join("\n");
      if (psCalls === 2) return ["  412   412 Z", "  416   412 S"].join("\n");
      return "  412   412 Z\n";
    },
  });

  assert.equal(psCalls, 3);
  assert.ok(killed.some(([pid, sig]) => pid === 413 && sig === "SIGKILL"));
  assert.ok(killed.some(([pid, sig]) => pid === 416 && sig === "SIGKILL"));
});

test("macOS terminateHostProcess survives S->SE EPERM race and still kills live siblings", async () => {
  const killed = [];
  let psCalls = 0;
  await terminateHostProcess(412, 1_000, {
    platform: "darwin",
    kill(targetPid, signal) {
      killed.push([targetPid, signal]);
      if (targetPid === -412) throw errnoError("EPERM");
      if (targetPid === 413) throw errnoError("EPERM");
    },
    async runCommand() {
      psCalls += 1;
      if (psCalls === 1) return ["  412   412 Z", "  413   412 S", "  414   412 S"].join("\n");
      if (psCalls === 2) return ["  412   412 Z", "  413   412 SE"].join("\n");
      return "  412   412 Z\n";
    },
  });

  assert.ok(
    killed.some(([pid, sig]) => pid === 414 && sig === "SIGKILL"),
    "sibling 414 must still be killed",
  );
  assert.ok(psCalls >= 2, "must re-probe ps after EPERM on S member");
});

test("macOS zombie-only process group exits immediately in terminateHostProcess and waitForProcessGroupExit", async () => {
  let waited = false;
  await terminateHostProcess(412, 1_000, {
    platform: "darwin",
    kill() {
      throw errnoError("EPERM");
    },
    async runCommand() {
      return "  412   412 Z\n";
    },
    async waitForExit() {
      waited = true;
    },
  });
  assert.equal(waited, false);

  await waitForProcessGroupExit(412, {
    timeoutMs: 200,
    platform: "darwin",
    kill() {
      throw errnoError("EPERM");
    },
    async runCommand(command, args) {
      assert.equal(command, "/bin/ps");
      assert.deepEqual(args, ["-A", "-o", "pid=,pgid=,stat="]);
      return "  412   412 Z\n";
    },
  });
});

test(
  "POSIX terminateHostProcess kills a real detached parent and same-PGID grandchild",
  { skip: process.platform === "win32", timeout: 10_000 },
  async (t) => {
    const workspace = await createTestDirectory(t, "coding-tools/posix-real-pgrp");
    const pidFile = join(workspace, "grandchild.pid");
    const script =
      'const { spawn } = require("node:child_process"); const { writeFileSync } = require("node:fs"); ' +
      'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], { stdio: "ignore" }); ' +
      'writeFileSync(process.argv[1], String(child.pid), "utf8"); setInterval(() => {}, 60000);';
    const parent = spawn(process.execPath, ["-e", script, pidFile], { detached: true, stdio: "ignore" });
    let grandchildPid;
    try {
      grandchildPid = await until(t, async () => {
        try {
          const parsed = Number((await readFile(pidFile, "utf8")).trim());
          return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
        } catch {
          return undefined;
        }
      });
      await terminateHostProcess(parent.pid, 5_000);
      assert.throws(() => process.kill(parent.pid, 0), { code: "ESRCH" });
      assert.throws(() => process.kill(grandchildPid, 0), { code: "ESRCH" });
    } finally {
      for (const pid of [parent.pid, grandchildPid]) {
        if (Number.isSafeInteger(pid) && pid > 0) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // Process already exited.
          }
        }
      }
    }
  },
);

test("terminateDetachedChildProcess guards against POSIX and Windows PID reuse after direct child exit", async () => {
  const killedWin = [];
  await terminateDetachedChildProcess({ pid: 412, exitCode: 0, signalCode: null }, 500, {
    platform: "win32",
    kill(targetPid, signal) {
      killedWin.push([targetPid, signal]);
    },
  });
  assert.deepEqual(killedWin, []);

  const killedRecycled = [];
  await terminateDetachedChildProcess({ pid: 412, exitCode: 0, signalCode: null }, 500, {
    platform: "linux",
    kill(targetPid, signal) {
      if (signal !== 0) killedRecycled.push([targetPid, signal]);
    },
    async runCommand() {
      return "  412   412 Ss\n  413   412 S\n";
    },
  });
  assert.deepEqual(killedRecycled, [], "must not signal PGID when reaped leader PID is present (recycled)");

  const killedDescendant = [];
  let psCount = 0;
  await terminateDetachedChildProcess({ pid: 412, exitCode: 0, signalCode: null }, 500, {
    platform: "linux",
    kill(targetPid, signal) {
      if (signal !== 0) killedDescendant.push([targetPid, signal]);
      if (signal === "SIGKILL") return;
      if (psCount > 0) throw errnoError("ESRCH");
    },
    async runCommand() {
      psCount += 1;
      return "  413   412 S\n";
    },
    async waitForExit() {
      // Exited after SIGKILL.
    },
  });
  assert.deepEqual(killedDescendant, [[-412, "SIGKILL"]]);
});

test("host execution.spawn strips secret-matching inherited env vars when env is omitted", async (t) => {
  const workspace = await createTestDirectory(t, "coding-tools/env-sanitize");
  const previousToken = process.env.MAYBECODE_CONTROL_TOKEN;
  const previousSafe = process.env.MAY_TEST_TOOLCHAIN_VAR;
  process.env.MAYBECODE_CONTROL_TOKEN = "top-secret-control-token";
  process.env.MAY_TEST_TOOLCHAIN_VAR = "visible-value";
  const env = await openCodingExecutionEnvironment({ workspace, isolation: { mode: "host" } });
  try {
    const child = env.spawn(
      process.execPath,
      [
        "-e",
        "process.stdout.write(JSON.stringify({ token: process.env.MAYBECODE_CONTROL_TOKEN ?? null, safe: process.env.MAY_TEST_TOOLCHAIN_VAR ?? null }))",
      ],
      { cwd: workspace, signal: new AbortController().signal },
    );
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += chunk.toString("utf8");
    });
    assert.equal((await once(child, "close"))[0], 0);
    assert.deepEqual(JSON.parse(out), { token: null, safe: "visible-value" });
  } finally {
    await env.close();
    if (previousToken === undefined) delete process.env.MAYBECODE_CONTROL_TOKEN;
    else process.env.MAYBECODE_CONTROL_TOKEN = previousToken;
    if (previousSafe === undefined) delete process.env.MAY_TEST_TOOLCHAIN_VAR;
    else process.env.MAY_TEST_TOOLCHAIN_VAR = previousSafe;
  }
});

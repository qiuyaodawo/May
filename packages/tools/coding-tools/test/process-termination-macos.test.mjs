import assert from "node:assert/strict";
import test from "node:test";
import { parseProcessGroupMembers, runBoundedCommand, terminateHostProcess } from "../dist/process-termination.js";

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

import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { hasErrorCode } from "@sortedyuan/may/storage";
import { CodingToolError } from "./errors.js";

const DEFAULT_TERMINATION_TIMEOUT_MS = 10_000;
const POLL_INTERVAL_MS = 10;

export interface ProcessGroupWaitOptions {
  readonly timeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly platform?: NodeJS.Platform;
  readonly kill?: (pid: number, signal: NodeJS.Signals | 0) => void;
  readonly runCommand?: typeof runBoundedCommand;
  readonly signalOnPoll?: NodeJS.Signals;
}

export interface WindowsTerminationOptions {
  readonly timeoutMs?: number;
  readonly spawnTaskkill?: (pid: number, timeoutMs: number) => ChildProcess;
}

export interface ProcessGroupMember {
  readonly pid: number;
  readonly stat: string;
}

export interface TerminateHostProcessOptions {
  readonly platform?: NodeJS.Platform;
  readonly kill?: (pid: number, signal: NodeJS.Signals | 0) => void;
  readonly runCommand?: typeof runBoundedCommand;
  readonly waitForExit?: (pid: number, options?: ProcessGroupWaitOptions) => Promise<void>;
}

export function parseProcessGroupMembers(stdout: string, pgid: number): ProcessGroupMember[] {
  const members: ProcessGroupMember[] = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/u.exec(line);
    if (!match) continue;
    const memberPid = Number(match[1]);
    const memberPgid = Number(match[2]);
    const stat = match[3];
    if (memberPgid === pgid && Number.isSafeInteger(memberPid) && memberPid > 0 && stat !== undefined) {
      members.push({ pid: memberPid, stat });
    }
  }
  return members;
}

let activeHostProcessCloseTimeoutMs = DEFAULT_TERMINATION_TIMEOUT_MS;
const abandonedChildListeners = new WeakMap<ChildProcess, Set<(error: unknown) => void>>();

/** Internal test seam for host pipe-close timeout (not re-exported from package index). */
export function setHostProcessCloseTimeoutForTesting(timeoutMs?: number): void {
  activeHostProcessCloseTimeoutMs = timeoutMs ?? DEFAULT_TERMINATION_TIMEOUT_MS;
}

export function getHostProcessCloseTimeoutMs(): number {
  return activeHostProcessCloseTimeoutMs;
}

/** Internal hook letting shell commands fail immediately when host cleanup abandons a child. */
export function onHostChildAbandoned(child: ChildProcess, listener: (error: unknown) => void): () => void {
  let listeners = abandonedChildListeners.get(child);
  if (listeners === undefined) {
    listeners = new Set();
    abandonedChildListeners.set(child, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyHostChildAbandoned(child: ChildProcess, error: unknown): void {
  const listeners = abandonedChildListeners.get(child);
  if (listeners === undefined) return;
  abandonedChildListeners.delete(child);
  for (const listener of listeners) {
    listener(error);
  }
}

/**
 * Spawn a short-lived probe command with a hard wall-clock deadline. Unlike `execFile({ timeout })`,
 * expiry immediately rejects, sends `SIGKILL`, destroys stdout, and unrefs the child so a hung
 * or SIGTERM-ignoring probe process can never outlast the cleanup budget.
 */
export function runBoundedCommand(
  command: string,
  args: readonly string[],
  timeoutMs: number,
  timeoutMessage = `Command ${command} timed out after ${timeoutMs}ms`,
): Promise<string> {
  const limitMs = Math.max(1, Math.ceil(timeoutMs));
  return new Promise<string>((resolveOutput, rejectOutput) => {
    const child = spawn(command, [...args], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let settled = false;
    let stdout = "";
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Process may have already exited.
        }
        child.stdout?.destroy();
        child.unref();
        rejectOutput(new CodingToolError("CODING_EXECUTION_TERMINATION_TIMEOUT", timeoutMessage));
      });
    }, limitMs);
    timer.unref();
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.once("error", (error) => {
      finish(() => rejectOutput(error));
    });
    child.once("close", (code, signal) => {
      finish(() => {
        if (signal !== null) {
          rejectOutput(new CodingToolError("CODING_EXECUTION_TERMINATION_TIMEOUT", timeoutMessage));
        } else if (code !== 0) {
          rejectOutput(new Error(`Command ${command} exited with code ${String(code)}`));
        } else {
          resolveOutput(stdout);
        }
      });
    });
  });
}

async function probeProcessGroupMembers(
  pid: number,
  timeoutMs: number,
  deadline: number,
  platform: NodeJS.Platform,
  runCommand: typeof runBoundedCommand,
): Promise<ProcessGroupMember[]> {
  const remainingBeforePs = deadline - performance.now();
  if (remainingBeforePs <= 0) {
    throw new CodingToolError(
      "CODING_EXECUTION_TERMINATION_TIMEOUT",
      `Process group ${pid} did not terminate within ${timeoutMs}ms`,
    );
  }
  const psCommand = platform === "darwin" ? "/bin/ps" : "ps";
  let stdout: string;
  try {
    stdout = await runCommand(
      psCommand,
      ["-A", "-o", "pid=,pgid=,stat="],
      remainingBeforePs,
      `Process group ${pid} did not terminate within ${timeoutMs}ms`,
    );
  } catch (psError) {
    if (psError instanceof CodingToolError && psError.code === "CODING_EXECUTION_TERMINATION_TIMEOUT") {
      throw psError;
    }
    if (deadline - performance.now() <= 0) {
      throw new CodingToolError(
        "CODING_EXECUTION_TERMINATION_TIMEOUT",
        `Process group ${pid} did not terminate within ${timeoutMs}ms`,
        { cause: psError },
      );
    }
    throw psError;
  }
  return parseProcessGroupMembers(stdout, pid);
}

/**
 * Wait until a POSIX process group has exited, bounded by `timeoutMs` so an
 * unkillable process (or hung `/bin/ps` on macOS) never hangs environment cleanup indefinitely.
 */
export async function waitForProcessGroupExit(pid: number, options: ProcessGroupWaitOptions = {}): Promise<void> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TERMINATION_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  const platform = options.platform ?? process.platform;
  const kill =
    options.kill ??
    ((targetPid: number, signal: NodeJS.Signals | 0) => {
      process.kill(targetPid, signal);
    });
  const runCommand = options.runCommand ?? runBoundedCommand;
  const signalOnPoll = options.signalOnPoll;
  const deadline = performance.now() + timeoutMs;
  const seenLiveEperm = new Set<number>();
  for (;;) {
    try {
      kill(-pid, signalOnPoll ?? 0);
    } catch (error) {
      if (hasErrorCode(error, "ESRCH")) return;
      if (platform !== "darwin" || !hasErrorCode(error, "EPERM")) throw error;
      const members = await probeProcessGroupMembers(pid, timeoutMs, deadline, platform, runCommand);
      const liveMembers = members.filter((member) => !member.stat.startsWith("Z"));
      if (liveMembers.length === 0) return;
      if (signalOnPoll !== undefined) {
        const currentLiveEperm = new Set<number>();
        let confirmedEperm: unknown;
        for (const member of liveMembers) {
          try {
            kill(member.pid, signalOnPoll);
          } catch (memberError) {
            if (hasErrorCode(memberError, "ESRCH")) continue;
            if (hasErrorCode(memberError, "EPERM")) {
              if (member.stat.includes("E")) continue;
              currentLiveEperm.add(member.pid);
              if (seenLiveEperm.has(member.pid)) confirmedEperm ??= memberError;
              continue;
            }
            throw memberError;
          }
        }
        seenLiveEperm.clear();
        for (const candidate of currentLiveEperm) seenLiveEperm.add(candidate);
        if (confirmedEperm !== undefined) throw confirmedEperm;
      }
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      throw new CodingToolError(
        "CODING_EXECUTION_TERMINATION_TIMEOUT",
        `Process group ${pid} did not terminate within ${timeoutMs}ms`,
      );
    }
    await delay(Math.min(pollIntervalMs, Math.max(1, remaining)));
  }
}

export async function terminateWindowsProcessTree(pid: number, options: WindowsTerminationOptions = {}): Promise<void> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TERMINATION_TIMEOUT_MS;
  const limitMs = Math.max(1, Math.ceil(timeoutMs));
  const spawnTaskkill =
    options.spawnTaskkill ??
    ((targetPid: number) =>
      spawn("taskkill", ["/pid", String(targetPid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      }));

  const killer = spawnTaskkill(pid, limitMs);
  const { code, signal } = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolveStop, rejectStop) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const timer = setTimeout(() => {
        finish(() => {
          try {
            killer.kill("SIGKILL");
          } catch {
            // Helper may have already exited.
          }
          killer.unref();
          rejectStop(
            new CodingToolError(
              "CODING_EXECUTION_TERMINATION_TIMEOUT",
              `Windows taskkill timed out after ${timeoutMs}ms while terminating process tree ${pid}`,
            ),
          );
        });
      }, limitMs);
      timer.unref();
      killer.once("error", (error) => {
        finish(() => {
          killer.unref();
          rejectStop(error);
        });
      });
      killer.once("close", (exitCode, exitSignal) => {
        finish(() => resolveStop({ code: exitCode, signal: exitSignal }));
      });
    },
  );
  if (signal !== null) {
    throw new CodingToolError(
      "CODING_EXECUTION_TERMINATION_TIMEOUT",
      `Windows taskkill timed out after ${timeoutMs}ms while terminating process tree ${pid}`,
    );
  }
  if (code === 0) return;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (hasErrorCode(error, "ESRCH")) return;
  }
  throw new CodingToolError(
    "CODING_EXECUTION_TERMINATION_FAILED",
    `Windows taskkill failed with exit code ${String(code)} while terminating process tree ${pid}`,
  );
}

async function terminateMacosProcessGroupOnEperm(
  pid: number,
  timeoutMs: number,
  deadline: number,
  kill: (targetPid: number, signal: NodeJS.Signals | 0) => void,
  runCommand: typeof runBoundedCommand,
): Promise<boolean> {
  const members = await probeProcessGroupMembers(pid, timeoutMs, deadline, "darwin", runCommand);
  const liveMembers = members.filter((member) => !member.stat.startsWith("Z"));
  if (liveMembers.length === 0) return false;
  const unknownEperm: { member: ProcessGroupMember; error: unknown }[] = [];
  for (const member of liveMembers) {
    try {
      kill(member.pid, "SIGKILL");
    } catch (memberError) {
      if (hasErrorCode(memberError, "ESRCH")) continue;
      if (hasErrorCode(memberError, "EPERM")) {
        if (member.stat.includes("E")) continue;
        unknownEperm.push({ member, error: memberError });
        continue;
      }
      throw memberError;
    }
  }
  if (unknownEperm.length > 0) {
    const refreshed = await probeProcessGroupMembers(pid, timeoutMs, deadline, "darwin", runCommand);
    const refreshedByPid = new Map(refreshed.map((member) => [member.pid, member]));
    const seenPids = new Set(liveMembers.map((member) => member.pid));
    for (const member of refreshed) {
      if (member.stat.startsWith("Z") || seenPids.has(member.pid)) continue;
      try {
        kill(member.pid, "SIGKILL");
      } catch (memberError) {
        if (hasErrorCode(memberError, "ESRCH")) continue;
        if (hasErrorCode(memberError, "EPERM") && member.stat.includes("E")) continue;
        // Deferred to waitForProcessGroupExit or confirmed below.
      }
    }
    for (const { member, error } of unknownEperm) {
      const current = refreshedByPid.get(member.pid);
      if (current !== undefined && !current.stat.startsWith("Z") && !current.stat.includes("E")) {
        throw error;
      }
    }
    if (!refreshed.some((member) => !member.stat.startsWith("Z"))) return false;
  }
  return true;
}

export async function terminateHostProcess(
  pid: number,
  timeoutMs = DEFAULT_TERMINATION_TIMEOUT_MS,
  options: TerminateHostProcessOptions = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    await terminateWindowsProcessTree(pid, { timeoutMs });
    return;
  }
  const kill =
    options.kill ??
    ((targetPid: number, signal: NodeJS.Signals | 0) => {
      process.kill(targetPid, signal);
    });
  const runCommand = options.runCommand ?? runBoundedCommand;
  const deadline = performance.now() + timeoutMs;
  let shouldWait = true;
  try {
    kill(-pid, "SIGKILL");
  } catch (error) {
    if (hasErrorCode(error, "ESRCH")) return;
    if (platform !== "darwin" || !hasErrorCode(error, "EPERM")) throw error;
    shouldWait = await terminateMacosProcessGroupOnEperm(pid, timeoutMs, deadline, kill, runCommand);
  }
  if (!shouldWait) return;
  const remainingMs = deadline - performance.now();
  if (remainingMs <= 0) {
    throw new CodingToolError(
      "CODING_EXECUTION_TERMINATION_TIMEOUT",
      `Process group ${pid} did not terminate within ${timeoutMs}ms`,
    );
  }
  if (options.waitForExit !== undefined) {
    await options.waitForExit(pid, { timeoutMs: remainingMs });
    return;
  }
  await waitForProcessGroupExit(pid, {
    timeoutMs: remainingMs,
    platform,
    kill,
    runCommand,
    signalOnPoll: "SIGKILL",
  });
}

export async function terminateDetachedChildProcess(
  child: Pick<ChildProcess, "pid" | "exitCode" | "signalCode">,
  timeoutMs = DEFAULT_TERMINATION_TIMEOUT_MS,
  options: TerminateHostProcessOptions = {},
): Promise<void> {
  if (child.pid === undefined) return;
  const platform = options.platform ?? process.platform;
  const alreadyExited = child.exitCode !== null || child.signalCode !== null;
  if (alreadyExited) {
    if (platform === "win32") return;
    const kill =
      options.kill ??
      ((targetPid: number, signal: NodeJS.Signals | 0) => {
        process.kill(targetPid, signal);
      });
    const runCommand = options.runCommand ?? runBoundedCommand;
    const deadline = performance.now() + timeoutMs;
    try {
      kill(-child.pid, 0);
    } catch (error) {
      if (hasErrorCode(error, "ESRCH")) return;
      if (platform !== "darwin" || !hasErrorCode(error, "EPERM")) return;
    }
    let members: ProcessGroupMember[];
    try {
      members = await probeProcessGroupMembers(child.pid, timeoutMs, deadline, platform, runCommand);
    } catch {
      // Cannot verify PGID ownership after direct child exited; avoid signaling a possibly recycled PID.
      return;
    }
    if (members.some((member) => member.pid === child.pid)) {
      // Direct child was already reaped by Node; a matching PID proves the OS recycled it.
      return;
    }
    if (!members.some((member) => !member.stat.startsWith("Z"))) return;
    const remainingMs = Math.max(1, deadline - performance.now());
    await terminateHostProcess(child.pid, remainingMs, options);
    return;
  }
  await terminateHostProcess(child.pid, timeoutMs, options);
}

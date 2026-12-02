import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { hasErrorCode } from "@sortedyuan/may/storage";
import treeKill from "tree-kill";

const DEFAULT_TERMINATION_TIMEOUT_MS = 5_000;
const DEFAULT_DRAIN_TIMEOUT_MS = 2_000;
const POLL_INTERVAL_MS = 10;

let activeDrainTimeoutMs = DEFAULT_DRAIN_TIMEOUT_MS;

/** Internal test seam for eval pipe-drain timeout (not re-exported from package index). */
export function setEvalProcessDrainTimeoutForTesting(timeoutMs?: number): void {
  activeDrainTimeoutMs = timeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
}

export function getEvalProcessDrainTimeoutMs(): number {
  return activeDrainTimeoutMs;
}

export interface EvalProcessGroupMember {
  readonly pid: number;
  readonly stat: string;
}

export interface EvalTerminationOptions {
  readonly timeoutMs?: number;
  readonly platform?: NodeJS.Platform;
  readonly kill?: (pid: number, signal: NodeJS.Signals | 0) => void;
  readonly runCommand?: typeof runBoundedPs;
  readonly killWindowsTree?: (pid: number, callback: (error?: Error) => void) => void;
}

export function parsePosixProcessGroupMembers(stdout: string, pgid: number): EvalProcessGroupMember[] {
  const members: EvalProcessGroupMember[] = [];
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

export function runBoundedPs(command: string, args: readonly string[], timeoutMs: number): Promise<string> {
  const limitMs = Math.max(1, Math.ceil(timeoutMs));
  return new Promise<string>((resolveOutput, rejectOutput) => {
    const child = spawn(command, [...args], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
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
          // Helper may have already exited.
        }
        child.stdout?.destroy();
        child.unref();
        rejectOutput(new Error(`Command ${command} timed out after ${limitMs}ms`));
      });
    }, limitMs);
    timer.unref();
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.once("error", (error) => finish(() => rejectOutput(error)));
    child.once("close", (code, signal) => {
      finish(() => {
        if (signal !== null || code !== 0) {
          rejectOutput(new Error(`Command ${command} failed (${String(code ?? signal)})`));
        } else {
          resolveOutput(stdout);
        }
      });
    });
  });
}

async function probeGroup(
  pid: number,
  deadline: number,
  platform: NodeJS.Platform,
  runCommand: typeof runBoundedPs,
): Promise<EvalProcessGroupMember[] | undefined> {
  const remaining = deadline - performance.now();
  if (remaining <= 0) return undefined;
  const psCommand = platform === "darwin" ? "/bin/ps" : "ps";
  try {
    const stdout = await runCommand(psCommand, ["-A", "-o", "pid=,pgid=,stat="], remaining);
    return parsePosixProcessGroupMembers(stdout, pid);
  } catch {
    return undefined;
  }
}

async function terminateWindowsChild(
  pid: number,
  timeoutMs: number,
  kill: (targetPid: number, signal: NodeJS.Signals | 0) => void,
  killWindowsTree: (targetPid: number, callback: (error?: Error) => void) => void,
): Promise<boolean> {
  const limitMs = Math.max(1, Math.ceil(timeoutMs));
  return await new Promise<boolean>((resolveStop) => {
    let settled = false;
    const finish = (confirmed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveStop(confirmed);
    };
    const timer = setTimeout(() => {
      finish(false);
    }, limitMs);
    timer.unref();
    try {
      killWindowsTree(pid, (error) => {
        if (error === undefined || error === null) {
          finish(true);
          return;
        }
        try {
          kill(pid, 0);
          finish(false);
        } catch (probeError) {
          finish(hasErrorCode(probeError, "ESRCH"));
        }
      });
    } catch {
      finish(false);
    }
  });
}

export async function terminateEvalChildProcess(
  child: Pick<ChildProcess, "pid" | "exitCode" | "signalCode">,
  options: EvalTerminationOptions = {},
): Promise<boolean> {
  if (child.pid === undefined) return false;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TERMINATION_TIMEOUT_MS;
  const platform = options.platform ?? process.platform;
  const kill =
    options.kill ??
    ((targetPid: number, signal: NodeJS.Signals | 0) => {
      process.kill(targetPid, signal);
    });
  const runCommand = options.runCommand ?? runBoundedPs;
  const killWindowsTree =
    options.killWindowsTree ??
    ((targetPid: number, callback: (error?: Error) => void) => {
      treeKill(targetPid, "SIGKILL", callback);
    });

  const alreadyExited = child.exitCode !== null || child.signalCode !== null;
  if (platform === "win32") {
    if (alreadyExited) return true;
    return await terminateWindowsChild(child.pid, timeoutMs, kill, killWindowsTree);
  }

  const deadline = performance.now() + timeoutMs;
  if (alreadyExited) {
    try {
      kill(-child.pid, 0);
    } catch (error) {
      if (hasErrorCode(error, "ESRCH")) return true;
      if (platform !== "darwin" || !hasErrorCode(error, "EPERM")) return false;
    }
    const members = await probeGroup(child.pid, deadline, platform, runCommand);
    if (members === undefined) return false;
    if (members.some((member) => member.pid === child.pid)) return false;
    if (!members.some((member) => !member.stat.startsWith("Z"))) return true;
  }

  const seenLiveEperm = new Set<number>();
  for (;;) {
    try {
      kill(-child.pid, "SIGKILL");
    } catch (error) {
      if (hasErrorCode(error, "ESRCH")) return true;
      if (platform !== "darwin" || !hasErrorCode(error, "EPERM")) return false;
      const members = await probeGroup(child.pid, deadline, platform, runCommand);
      if (members === undefined) return false;
      const liveMembers = members.filter((member) => !member.stat.startsWith("Z"));
      if (liveMembers.length === 0) return true;
      const currentLiveEperm = new Set<number>();
      let unauthorized = false;
      for (const member of liveMembers) {
        try {
          kill(member.pid, "SIGKILL");
        } catch (memberError) {
          if (hasErrorCode(memberError, "ESRCH")) continue;
          if (hasErrorCode(memberError, "EPERM")) {
            if (member.stat.includes("E")) continue;
            currentLiveEperm.add(member.pid);
            if (seenLiveEperm.has(member.pid)) unauthorized = true;
            continue;
          }
          return false;
        }
      }
      seenLiveEperm.clear();
      for (const candidate of currentLiveEperm) seenLiveEperm.add(candidate);
      if (unauthorized) return false;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) return false;
    await delay(Math.min(POLL_INTERVAL_MS, Math.max(1, remaining)));
  }
}

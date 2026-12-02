import { execFile, type ChildProcess } from "node:child_process";

export interface HostSpawnSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly detached: boolean;
  readonly windowsVerbatimArguments?: boolean;
}

function assertSafeCmdToken(value: string): void {
  if (/[\r\n\0"]/u.test(value)) {
    throw new Error("宿主启动参数包含非法控制字符或引号。");
  }
}

function escapeCrtSegment(segment: string): string {
  const escaped = segment.replace(/(\\+)$/u, "$1$1");
  return `"${escaped}"`;
}

function quoteWindowsCmdArg(value: string): string {
  assertSafeCmdToken(value);
  if (!value.includes("%")) return escapeCrtSegment(value);
  // Splitting on `%` and rejoining with unquoted `^%` prevents `cmd.exe /c` from expanding `%VAR%`
  // while preserving exact literal `%` bytes in the child's CRT argv parsing.
  return value.split("%").map(escapeCrtSegment).join("^%");
}

/**
 * Formats a command line for `cmd.exe /d /v:off /s /c <commandLine>` with `windowsVerbatimArguments: true`.
 * Safely neutralizes `&`, `|`, `<`, `>`, `(`, `)`, `^`, `!`, spaces, quotes, and `%VAR%` expansion.
 */
export function formatWindowsCmdCommand(binary: string, args: readonly string[]): string {
  assertSafeCmdToken(binary);
  const tokens = [quoteWindowsCmdArg(binary), ...args.map(quoteWindowsCmdArg)];
  return `"${tokens.join(" ")}"`;
}

/**
 * Resolves how to spawn a MaybeCode host binary across platforms:
 * - `.js`/`.mjs`/`.cjs` run directly via `process.execPath` (`ELECTRON_RUN_AS_NODE=1` in Electron).
 * - POSIX binaries spawn directly in their own process group (`detached: true`) for clean tree teardown.
 * - Windows `.exe`/`.com` spawn directly; `.cmd`/`.bat` or bare commands (e.g. `maybecode`) spawn via
 *   `cmd.exe /d /v:off /s /c` with strict verbatim quoting to avoid `EINVAL` and shell injection.
 */
export function resolveHostSpawnSpec(options: {
  readonly binary: string;
  readonly baseArgs: readonly string[];
  readonly token: string;
  readonly useElectronNode: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
}): HostSpawnSpec {
  const platform = options.platform ?? process.platform;
  const lower = options.binary.toLowerCase();
  const isScript = lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs");
  const baseEnv = options.env ?? process.env;
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    MAYBECODE_CONTROL_TOKEN: options.token,
    ...(isScript && options.useElectronNode ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
  };

  if (isScript) {
    return {
      command: process.execPath,
      args: [options.binary, ...options.baseArgs],
      env,
      detached: platform !== "win32",
    };
  }

  if (platform !== "win32") {
    return {
      command: options.binary,
      args: [...options.baseArgs],
      env,
      detached: true,
    };
  }

  if (lower.endsWith(".exe") || lower.endsWith(".com")) {
    return {
      command: options.binary,
      args: [...options.baseArgs],
      env,
      detached: false,
    };
  }

  const comspec = baseEnv.ComSpec || baseEnv.COMSPEC || "cmd.exe";
  return {
    command: comspec,
    args: ["/d", "/v:off", "/s", "/c", formatWindowsCmdCommand(options.binary, options.baseArgs)],
    env,
    detached: false,
    windowsVerbatimArguments: true,
  };
}

function killPosixTree(child: ChildProcess, signal: "SIGTERM" | "SIGKILL"): void {
  if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to direct child signal when process is not a group leader or already exited.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Process may have exited right before signal delivery.
  }
}

function killWindowsTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) {
    try {
      child.kill("SIGKILL");
    } catch {
      // Process may have exited already.
    }
    return Promise.resolve();
  }
  return new Promise<void>((resolveKill) => {
    execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 3_000 }, () => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Process already terminated by taskkill.
        }
      }
      resolveKill();
    });
  });
}

/**
 * Gracefully terminates a host process (stdin EOF -> POSIX SIGTERM -> platform tree hard-kill)
 * with a bounded post-kill wait so shutdown never hangs indefinitely.
 */
export async function terminateHostProcess(
  child: ChildProcess,
  exited: Promise<void>,
  shutdownTimeoutMs: number,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;

  // Close stdin first so `--ready-json` hosts flush session state and exit gracefully on all platforms.
  try {
    child.stdin?.end();
  } catch {
    // Stdin may already be closed.
  }

  let sigtermHandle: ReturnType<typeof setTimeout> | undefined;
  let killHandle: ReturnType<typeof setTimeout> | undefined;

  if (platform !== "win32") {
    const sigtermDelay = Math.max(250, Math.floor(shutdownTimeoutMs / 2));
    sigtermHandle = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      killPosixTree(child, "SIGTERM");
    }, sigtermDelay);
  }

  let timedOut = false;
  const timeout = new Promise<void>((resolveTimeout) => {
    killHandle = setTimeout(() => {
      timedOut = true;
      if (child.exitCode === null && child.signalCode === null) {
        if (platform === "win32") {
          killWindowsTree(child)
            .catch(() => undefined)
            .finally(resolveTimeout);
          return;
        }
        killPosixTree(child, "SIGKILL");
      }
      resolveTimeout();
    }, shutdownTimeoutMs);
  });

  await Promise.race([exited, timeout]);
  if (sigtermHandle !== undefined) clearTimeout(sigtermHandle);
  if (killHandle !== undefined) clearTimeout(killHandle);

  if (child.exitCode !== null || child.signalCode !== null) {
    await exited;
    return;
  }

  if (timedOut) {
    let graceHandle: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<void>((resolveGrace) => {
      graceHandle = setTimeout(resolveGrace, 2_000);
    });
    await Promise.race([exited, grace]);
    if (graceHandle !== undefined) clearTimeout(graceHandle);
  } else {
    await exited;
  }
}

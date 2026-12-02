import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { getEvalProcessDrainTimeoutMs, terminateEvalChildProcess } from "./process-termination.js";

/** @experimental */
export interface EvalCommand {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly maxOutputBytes?: number;
}
/** @experimental */
export interface CommandOutcome {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly processId: number;
  readonly processTerminationConfirmed: boolean;
}
/** @experimental */
export interface EvalProcess {
  readonly result: Promise<CommandOutcome>;
  cancel(): Promise<boolean>;
}

/** @experimental */
export function startEvalProcess(command: EvalCommand, signal: AbortSignal): EvalProcess {
  signal.throwIfAborted();
  if (
    typeof command.executable !== "string" ||
    !command.executable ||
    command.executable.includes("\0") ||
    !Array.isArray(command.args) ||
    command.args.some((arg) => typeof arg !== "string" || arg.includes("\0"))
  )
    throw new TypeError("Invalid evaluation command");
  if (typeof command.cwd !== "string" || !command.cwd || !isAbsolute(command.cwd) || command.cwd.includes("\0"))
    throw new TypeError("Evaluation command cwd must be an absolute path");
  for (const [key, value] of Object.entries(command.env ?? {}))
    if (!key || /[=\0]/u.test(key) || typeof value !== "string" || value.includes("\0"))
      throw new TypeError("Invalid evaluation command environment");
  const limit = command.maxOutputBytes ?? 262_144;
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Output limit must be a positive integer");
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "Path", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "LANG", "LC_ALL"])
    if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, command.env);
  const child = spawn(command.executable, [...command.args], {
    cwd: command.cwd,
    env,
    shell: false,
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  let finished = false;
  let truncated = false;
  let cancelPromise: Promise<boolean> | undefined;
  let cancelConfirmed = true;
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  let drainTimedOut = false;
  function createCollector() {
    const chunks: Buffer[] = [];
    let bytes = 0;
    return {
      append(chunk: Buffer) {
        const remaining = limit - bytes;
        if (remaining <= 0) {
          if (chunk.length > 0) truncated = true;
          return;
        }
        if (chunk.length > remaining) {
          truncated = true;
          chunks.push(chunk.subarray(0, remaining));
          bytes += remaining;
        } else {
          chunks.push(chunk);
          bytes += chunk.length;
        }
      },
      text() {
        return Buffer.concat(chunks).toString("utf8");
      },
    };
  }
  const stdout = createCollector();
  const stderr = createCollector();
  child.stdout.on("data", (chunk: Buffer) => {
    stdout.append(chunk);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr.append(chunk);
  });
  let settleOutcome: ((outcome: CommandOutcome) => void) | undefined;
  let rejectOutcome: ((error: unknown) => void) | undefined;
  const finishWith = (outcome: CommandOutcome) => {
    if (finished) return;
    finished = true;
    if (drainTimer !== undefined) {
      clearTimeout(drainTimer);
      drainTimer = undefined;
    }
    signal.removeEventListener("abort", abort);
    settleOutcome?.(outcome);
  };
  const armDrainTimer = () => {
    if (finished || drainTimer !== undefined) return;
    const drainMs = Math.max(1, Math.ceil(getEvalProcessDrainTimeoutMs()));
    drainTimer = setTimeout(() => {
      if (finished) return;
      drainTimedOut = true;
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      finishWith({
        exitCode: child.exitCode,
        signal: child.signalCode,
        stdout: stdout.text(),
        stderr: stderr.text(),
        truncated,
        processId: child.pid ?? 0,
        processTerminationConfirmed: false,
      });
    }, drainMs);
    drainTimer.unref();
  };
  const cancel = (): Promise<boolean> => {
    if (finished) return Promise.resolve(cancelConfirmed && !drainTimedOut);
    if (cancelPromise !== undefined) return cancelPromise;
    cancelPromise = terminateEvalChildProcess(child)
      .catch(() => false)
      .then((confirmed) => {
        cancelConfirmed = confirmed;
        if (!finished) armDrainTimer();
        return confirmed;
      });
    return cancelPromise;
  };
  const abort = () => {
    cancel().then(
      () => undefined,
      () => undefined,
    );
  };
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  const result = new Promise<CommandOutcome>((accept, reject) => {
    settleOutcome = accept;
    rejectOutcome = reject;
    child.once("error", (error) => {
      if (finished) return;
      finished = true;
      if (drainTimer !== undefined) {
        clearTimeout(drainTimer);
        drainTimer = undefined;
      }
      signal.removeEventListener("abort", abort);
      rejectOutcome?.(error);
    });
    child.once("close", (exitCode, exitSignal) => {
      if (finished) return;
      const complete = (confirmed: boolean) => {
        if (finished) return;
        cancelConfirmed = confirmed;
        if (child.pid === undefined) {
          finished = true;
          if (drainTimer !== undefined) {
            clearTimeout(drainTimer);
            drainTimer = undefined;
          }
          signal.removeEventListener("abort", abort);
          reject(new Error("Evaluation process has no identity"));
          return;
        }
        finishWith({
          exitCode,
          signal: exitSignal,
          stdout: stdout.text(),
          stderr: stderr.text(),
          truncated,
          processId: child.pid,
          processTerminationConfirmed: confirmed && !drainTimedOut,
        });
      };
      const pendingCancel =
        cancelPromise ??
        (child.pid === undefined
          ? Promise.resolve(false)
          : (cancelPromise = terminateEvalChildProcess(child)
              .catch(() => false)
              .then((confirmed) => {
                cancelConfirmed = confirmed;
                return confirmed;
              })));
      pendingCancel.then(
        (confirmed) => complete(confirmed),
        () => complete(false),
      );
    });
  });
  return {
    result,
    async cancel() {
      const confirmed = await cancel();
      const outcome = await result.catch(() => undefined);
      return confirmed && outcome !== undefined && outcome.processTerminationConfirmed;
    },
  };
}

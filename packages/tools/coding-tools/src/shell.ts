import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { omitUndefined, type Tool, type ToolProgressUpdate } from "@sortedyuan/may/core";
import { CodingToolError } from "./errors.js";
import {
  getHostProcessCloseTimeoutMs,
  onHostChildAbandoned,
  terminateDetachedChildProcess,
} from "./process-termination.js";
import { optionalPositiveInteger, requireObject, requirePositiveIntegerOption, requireString } from "./input.js";
import {
  type ShellToolOptions,
  type ShellProfile,
  prepareShellCommand,
  shellEnvironment,
  validateShellProfile,
} from "./shell-command.js";
import { ShellOutputCapture } from "./shell-output.js";
import { minimizeShellOutput } from "./shell-minimizer.js";
import type { ShellKind } from "./shell-kind.js";

export type { ShellProfile, ShellToolOptions } from "./shell-command.js";
export type { ShellKind } from "./shell-kind.js";

/** @experimental */
export const DEFAULT_SHELL_TIMEOUT_MS = 120_000;
/** @experimental */
export const DEFAULT_SHELL_MAX_TIMEOUT_MS = 600_000;
/** @experimental */
export const DEFAULT_SHELL_MAX_OUTPUT_BYTES = 1024 * 1024;

/** @experimental */
export interface ShellToolInfo {
  readonly kind: ShellKind;
  readonly displayName: string;
  readonly executable: string;
}

/** @experimental */
export interface ShellToolInput {
  readonly command: string;
  readonly timeoutMs?: number;
}

/** @experimental */
export interface ShellToolOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  /** Directory containing raw stdout and stderr files. */
  readonly outputPath?: string;
}

const shellToolInfo = Symbol("may.coding-tools.shell-info");

/** @experimental */
export function createDefaultShellProfile(platform: NodeJS.Platform = process.platform): ShellProfile {
  return platform === "win32" ? createPowerShellProfile() : createBashShellProfile();
}

/** @experimental */
export function createPowerShellProfile(
  options: { readonly executable?: string; readonly displayName?: string } = {},
): ShellProfile {
  const executable = options.executable ?? defaultPowerShellExecutable();
  const displayName =
    options.displayName ?? (/(?:^|[\\/])pwsh(?:\.exe)?$/iu.test(executable) ? "PowerShell 7" : "Windows PowerShell");
  return {
    kind: "powershell",
    displayName,
    executable,
    args: (command) => [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      powerShellScript(command),
    ],
  };
}

/** @experimental */
export function createBashShellProfile(
  options: { readonly executable?: string; readonly displayName?: string } = {},
): ShellProfile {
  return {
    kind: "bash",
    displayName: options.displayName ?? "Bash",
    executable: options.executable ?? "bash",
    args: (command) => ["-c", command],
  };
}

/** @experimental */
export function createShellTool(options: ShellToolOptions): Tool<ShellToolInput, ShellToolOutput> {
  const defaultTimeoutMs = requirePositiveIntegerOption(
    options.defaultTimeoutMs,
    DEFAULT_SHELL_TIMEOUT_MS,
    "defaultTimeoutMs",
  );
  const maxTimeoutMs = requirePositiveIntegerOption(options.maxTimeoutMs, DEFAULT_SHELL_MAX_TIMEOUT_MS, "maxTimeoutMs");
  const maxOutputBytes = requirePositiveIntegerOption(
    options.maxOutputBytes,
    DEFAULT_SHELL_MAX_OUTPUT_BYTES,
    "maxOutputBytes",
  );
  if (defaultTimeoutMs > maxTimeoutMs) {
    throw new RangeError("defaultTimeoutMs must not exceed maxTimeoutMs");
  }
  const profile = validateShellProfile(
    options.profile ??
      (options.execution?.isolation.mode === "container" ? createBashShellProfile() : createDefaultShellProfile()),
  );
  const info: ShellToolInfo = {
    kind: profile.kind,
    displayName: profile.displayName,
    executable: profile.executable,
  };

  const tool: Tool<ShellToolInput, ShellToolOutput> = {
    name: "shell",
    description: "Execute a shell command in the workspace using the configured execution environment.",
    inputSchema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: `Command written for ${info.displayName}`,
        },
        timeoutMs: { type: "integer", minimum: 1, maximum: maxTimeoutMs },
      },
      required: ["command"],
      additionalProperties: false,
    },
    parse(input) {
      const value = requireObject(input, "shell");
      const command = requireString(value.command, "shell", "command");
      const timeoutMs = optionalPositiveInteger(value.timeoutMs, "shell", "timeoutMs");
      if (timeoutMs !== undefined && timeoutMs > maxTimeoutMs) {
        throw new CodingToolError("CODING_TOOL_INVALID_INPUT", `shell: timeoutMs must not exceed ${maxTimeoutMs}`);
      }
      return omitUndefined({ command, timeoutMs });
    },
    async execute(input, context) {
      const { workspace, scan } = await prepareShellCommand(input.command, options, profile, context.signal);
      const directory =
        options.outputArtifactDirectory === undefined
          ? undefined
          : resolve(workspace.absolute, options.outputArtifactDirectory);
      const capture = new ShellOutputCapture(workspace.absolute, directory, maxOutputBytes);
      const minimize = options.outputMinimizer === true ? minimizeShellOutput : options.outputMinimizer;
      try {
        const result = await executeCommand(
          input.command,
          input.timeoutMs ?? defaultTimeoutMs,
          capture,
          workspace.absolute,
          options,
          profile,
          context.signal,
          context.report,
        );
        return {
          ...result,
          ...capture.finish((channel, text) => {
            const minimized = minimize?.(text, { command: input.command, channel, scan }) ?? text;
            if (Buffer.byteLength(minimized) > maxOutputBytes)
              throw new RangeError("Minimized output exceeds maxOutputBytes");
            return minimized;
          }),
        };
      } catch (error) {
        if (!(error instanceof CodingToolError) || error.code !== "CODING_TOOL_COMMAND_TIMEOUT") throw error;
        const output = capture.finish((_channel, text) => text);
        const excerpt = [output.stdout, output.stderr]
          .map((text) => text.slice(-2048))
          .join("\n")
          .trim();
        const path = output.outputPath === undefined ? "" : "\nRaw output: " + output.outputPath;
        throw new CodingToolError(error.code, error.message + (excerpt ? "\nPartial output:\n" + excerpt : "") + path, {
          cause: error,
        });
      } finally {
        capture.discard();
      }
    },
  };
  Object.defineProperty(tool, shellToolInfo, {
    value: Object.freeze(info),
    enumerable: true,
    writable: false,
    configurable: false,
  });
  return tool;
}

/** @experimental */
export function getShellToolInfo(tool: Tool): ShellToolInfo | undefined {
  const info = (tool as Tool & { readonly [shellToolInfo]?: ShellToolInfo })[shellToolInfo];
  return info === undefined ? undefined : { ...info };
}

/** @experimental */
export function shellRuntimeInstructions(info: ShellToolInfo): string {
  if (info.kind === "powershell") {
    return (
      "Use PowerShell syntax and cmdlets; do not assume POSIX utilities such " + "as ls, find, or head are installed."
    );
  }
  if (info.kind === "bash") {
    return "Use Bash syntax.";
  }
  return "Follow the configured shell's syntax.";
}

function executeCommand(
  command: string,
  timeoutMs: number,
  capture: ShellOutputCapture,
  cwd: string,
  options: ShellToolOptions,
  profile: ShellProfile,
  abortSignal: AbortSignal,
  report: (update: ToolProgressUpdate) => void,
): Promise<Pick<ShellToolOutput, "exitCode" | "signal">> {
  return new Promise((resolve, reject) => {
    const executionAbort = new AbortController();
    const child =
      options.execution === undefined
        ? spawn(profile.executable, [...profile.args(command)], {
            cwd,
            shell: false,
            env: shellEnvironment(options),
            detached: process.platform !== "win32",
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          })
        : options.execution.spawn(profile.executable, profile.args(command), {
            cwd,
            signal: executionAbort.signal,
            env: shellEnvironment(options),
          });
    const childStdout = child.stdout;
    const childStderr = child.stderr;
    if (childStdout === null || childStderr === null) {
      reject(
        new CodingToolError("CODING_TOOL_COMMAND_FAILED", "Execution environment must provide stdout and stderr pipes"),
      );
      return;
    }
    const stdout = new StringDecoder("utf8");
    const stderr = new StringDecoder("utf8");
    let settled = false;
    let timedOut = false;
    let cancelled = false;
    let captureFailure: CodingToolError | undefined;
    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (options.execution !== undefined) {
        executionAbort.abort();
        if (drainTimer === undefined) {
          drainTimer = setTimeout(() => {
            childStdout.destroy();
            childStderr.destroy();
            fail(
              captureFailure ??
                new CodingToolError(
                  cancelled ? "CODING_TOOL_CANCELLED" : "CODING_TOOL_COMMAND_TIMEOUT",
                  "shell: command stopped; process-tree termination could not be confirmed",
                ),
            );
          }, getHostProcessCloseTimeoutMs() + 500);
          drainTimer.unref();
        }
        return;
      }
      const terminationBudgetMs = getHostProcessCloseTimeoutMs();
      terminateDetachedChildProcess(child, terminationBudgetMs).catch(() => {
        // Fallback cleanup and timeout rejection are handled by drainTimer.
      });
      if (drainTimer === undefined) {
        drainTimer = setTimeout(
          () => {
            if (child.exitCode === null && child.signalCode === null) {
              try {
                child.kill("SIGKILL");
              } catch {
                // Child may have already exited before fallback SIGKILL.
              }
            }
            childStdout.destroy();
            childStderr.destroy();
            child.unref();
            fail(
              captureFailure ??
                new CodingToolError(
                  cancelled ? "CODING_TOOL_CANCELLED" : "CODING_TOOL_COMMAND_TIMEOUT",
                  "shell: command stopped; process-tree termination could not be confirmed",
                ),
            );
          },
          Math.min(1000, terminationBudgetMs),
        );
        drainTimer.unref();
      }
    };

    const append = (channel: "stdout" | "stderr", chunk: Buffer) => {
      if (captureFailure !== undefined || settled) return;
      try {
        capture.append(channel, chunk);
        const delta = (channel === "stdout" ? stdout : stderr).write(chunk);
        if (delta !== "") report({ type: "output.delta", channel, delta });
      } catch (error) {
        captureFailure = new CodingToolError("CODING_TOOL_COMMAND_FAILED", "shell: could not capture command output", {
          cause: error,
        });
        stop();
      }
    };
    childStdout.on("data", (chunk: Buffer) => append("stdout", chunk));
    childStderr.on("data", (chunk: Buffer) => append("stderr", chunk));

    const timeout = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    const abort = () => {
      cancelled = true;
      stop();
    };
    abortSignal.addEventListener("abort", abort, { once: true });

    let unsubscribeAbandoned: (() => void) | undefined;
    const cleanup = () => {
      clearTimeout(timeout);
      if (drainTimer !== undefined) clearTimeout(drainTimer);
      abortSignal.removeEventListener("abort", abort);
      unsubscribeAbandoned?.();
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (captureFailure !== undefined) {
        reject(captureFailure);
        return;
      }
      reject(error);
    };

    if (options.execution !== undefined) {
      unsubscribeAbandoned = onHostChildAbandoned(child, (error) => {
        childStdout.destroy();
        childStderr.destroy();
        if (cancelled) {
          fail(
            new CodingToolError(
              "CODING_TOOL_CANCELLED",
              "shell: command stopped; process-tree termination could not be confirmed",
              { cause: error },
            ),
          );
          return;
        }
        if (timedOut) {
          fail(
            new CodingToolError(
              "CODING_TOOL_COMMAND_TIMEOUT",
              `shell: command exceeded ${timeoutMs}ms; process-tree termination could not be confirmed`,
              { cause: error },
            ),
          );
          return;
        }
        fail(
          new CodingToolError(
            "CODING_TOOL_COMMAND_FAILED",
            "shell: execution environment abandoned command before process exit",
            { cause: error },
          ),
        );
      });
    }
    if (abortSignal.aborted) abort();

    child.once("error", (error) => {
      fail(
        new CodingToolError(
          "CODING_TOOL_COMMAND_FAILED",
          `shell: unable to start ${profile.displayName}: ${error.message}`,
          { cause: error },
        ),
      );
    });
    child.once("close", (exitCode, signal) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (cancelled) {
        reject(new CodingToolError("CODING_TOOL_CANCELLED", "shell: command was cancelled"));
        return;
      }
      if (timedOut) {
        reject(new CodingToolError("CODING_TOOL_COMMAND_TIMEOUT", `shell: command exceeded ${timeoutMs}ms`));
        return;
      }
      try {
        for (const [channel, decoder] of [
          ["stdout", stdout],
          ["stderr", stderr],
        ] as const) {
          const delta = decoder.end();
          if (delta !== "") report({ type: "output.delta", channel, delta });
        }
        resolve({ exitCode, signal });
      } catch (error) {
        reject(error);
      }
    });
  });
}

function powerShellScript(command: string): string {
  return (
    "$utf8 = [System.Text.UTF8Encoding]::new($false)\n" +
    "[Console]::OutputEncoding = $utf8\n" +
    "$OutputEncoding = $utf8\n" +
    "$global:LASTEXITCODE = $null\n" +
    command +
    "\n" +
    "$maySucceeded = $?\n" +
    "$mayExitCode = $LASTEXITCODE\n" +
    "if (-not $maySucceeded) {\n" +
    "  if (($null -ne $mayExitCode) -and ($mayExitCode -ne 0)) { exit $mayExitCode }\n" +
    "  exit 1\n" +
    "}\n" +
    "exit 0"
  );
}

function defaultPowerShellExecutable(): string {
  const path = process.env.PATH ?? process.env.Path;
  if (path !== undefined) {
    for (const directory of path.split(delimiter)) {
      if (directory !== "" && existsSync(join(directory, "pwsh.exe"))) {
        return "pwsh.exe";
      }
    }
  }
  return "powershell.exe";
}

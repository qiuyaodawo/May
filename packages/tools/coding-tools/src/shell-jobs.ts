import { randomUUID } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import { omitUndefined, type Tool } from "@sortedyuan/may/core";
import { CodingToolError } from "./errors.js";
import { confirmedShellStop, type CodingExecutionEnvironment } from "./execution.js";
import { optionalPositiveInteger, requireObject, requirePositiveIntegerOption, requireString } from "./input.js";
import { getHostProcessCloseTimeoutMs, onHostChildAbandoned } from "./process-termination.js";
import { prepareShellCommand, shellEnvironment, validateShellProfile } from "./shell-command.js";
import { JobOutput, sampleJobResources } from "./shell-job-output.js";
import {
  createBashShellProfile,
  createDefaultShellProfile,
  DEFAULT_SHELL_MAX_TIMEOUT_MS,
  DEFAULT_SHELL_TIMEOUT_MS,
  type ShellToolOptions,
} from "./shell.js";

const MAX_WAIT_MS = 60_000;
const MAX_ACTIVE = 4;
const MAX_RECORDS = 16;

/** @experimental */
export interface ShellJobOptions extends Omit<ShellToolOptions, "outputArtifactDirectory" | "outputMinimizer"> {
  readonly execution: CodingExecutionEnvironment;
}

/** @experimental */
export type ShellJobInput =
  | { readonly action: "start"; readonly command: string; readonly timeoutMs?: number }
  | { readonly action: "poll"; readonly jobId: string; readonly waitMs?: number }
  | { readonly action: "stop"; readonly jobId: string };

/** @experimental */
export interface ShellJobOutput {
  readonly jobId: string;
  readonly status: "running" | "stopping" | "exited" | "failed" | "stopped" | "timed-out" | "unconfirmed";
  readonly error?: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly stdoutBytes: number;
  readonly stderrBytes: number;
  readonly elapsedMs: number;
  readonly timeoutMs: number;
  readonly residentBytes?: number;
  readonly cpuSeconds?: number;
}

/** @experimental */
export interface ShellJobTool extends Tool<ShellJobInput, ShellJobOutput> {
  /** Stop and release all jobs of a finished, yielded or failed Run. */
  closeRun(runId: string): Promise<void>;
  /** Permanently close this tool before closing the execution environment. */
  close(): Promise<void>;
}

function parseInput(input: unknown, maxTimeoutMs: number): ShellJobInput {
  const name = "shell_job";
  const value = requireObject(input, name);
  const fields = (allowed: string[]) => {
    if (Object.keys(value).some((key) => key !== "action" && !allowed.includes(key)))
      throw new CodingToolError("CODING_TOOL_INVALID_INPUT", "shell_job: unexpected field for action");
  };
  switch (value.action) {
    case "start": {
      fields(["command", "timeoutMs"]);
      const command = requireString(value.command, name, "command");
      const timeoutMs = optionalPositiveInteger(value.timeoutMs, name, "timeoutMs");
      if (timeoutMs !== undefined && timeoutMs > maxTimeoutMs)
        throw new CodingToolError("CODING_TOOL_INVALID_INPUT", "shell_job: timeoutMs exceeds the configured limit");
      return { action: "start", command, ...omitUndefined({ timeoutMs }) };
    }
    case "poll": {
      fields(["jobId", "waitMs"]);
      const waitMs = value.waitMs === 0 ? 0 : optionalPositiveInteger(value.waitMs, name, "waitMs");
      if (waitMs !== undefined && waitMs > MAX_WAIT_MS)
        throw new CodingToolError("CODING_TOOL_INVALID_INPUT", "shell_job: waitMs must not exceed 60000");
      return { action: "poll", jobId: requireString(value.jobId, name, "jobId"), ...omitUndefined({ waitMs }) };
    }
    case "stop":
      fields(["jobId"]);
      return { action: "stop", jobId: requireString(value.jobId, name, "jobId") };
    default:
      throw new CodingToolError("CODING_TOOL_INVALID_INPUT", "shell_job: expected start, poll or stop");
  }
}

class Job {
  readonly id = randomUUID();
  readonly done: Promise<void>;
  readonly started = performance.now();
  readonly stdout: JobOutput;
  readonly stderr: JobOutput;
  private readonly waiters = new Set<() => void>();
  private readonly abort = new AbortController();
  private readonly child: ChildProcess;
  private stopReason?: "timed-out" | "stopped";
  private ended?: number;
  private error?: string;
  private status: ShellJobOutput["status"] = "running";

  constructor(
    readonly runId: string,
    readonly timeoutMs: number,
    maxBytes: number,
    signal: AbortSignal,
    spawn: (signal: AbortSignal) => ChildProcess,
  ) {
    this.stdout = new JobOutput(maxBytes);
    this.stderr = new JobOutput(maxBytes);
    const child = (this.child = spawn(this.abort.signal));
    this.done = new Promise<void>((resolve) => {
      const cancel = () => this.stop("stopped");
      const timeout = setTimeout(() => this.stop("timed-out"), timeoutMs);
      const fallback = () => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
        finish("unconfirmed");
      };
      let drain: ReturnType<typeof setTimeout> | undefined;
      const stopping = () => {
        clearTimeout(timeout);
        drain = setTimeout(fallback, getHostProcessCloseTimeoutMs() + 500);
      };
      const unsubscribe = onHostChildAbandoned(child, () => finish("unconfirmed"));
      const finish = (status: ShellJobOutput["status"]) => {
        if (this.finished) return;
        this.ended = performance.now();
        this.status = status;
        clearTimeout(timeout);
        clearTimeout(drain);
        signal.removeEventListener("abort", cancel);
        this.abort.signal.removeEventListener("abort", stopping);
        unsubscribe();
        for (const wake of this.waiters) wake();
        resolve();
      };
      const failure = (error: Error) => {
        this.error = error.message;
        if (child.pid === undefined) finish("failed");
        else this.stop("stopped");
      };
      child.once("error", failure);
      child.once("close", () => {
        if (this.finished) return;
        const reason = this.stopReason;
        if (!reason) {
          finish(this.error === undefined ? "exited" : "failed");
          return;
        }
        void confirmedShellStop(child).then(
          (confirmed) => finish(!confirmed ? "unconfirmed" : this.error ? "failed" : reason),
          () => finish("unconfirmed"),
        );
      });
      this.abort.signal.addEventListener("abort", stopping, { once: true });
      signal.addEventListener("abort", cancel, { once: true });
      if (!child.stdout || !child.stderr) {
        failure(new Error("Execution environment must provide stdout and stderr pipes"));
        return;
      }
      child.stdout.on("data", (chunk: Buffer) => this.stdout.append(chunk));
      child.stderr.on("data", (chunk: Buffer) => this.stderr.append(chunk));
      child.stdout.on("error", failure);
      child.stderr.on("error", failure);
      if (signal.aborted) cancel();
    });
  }

  get finished() {
    return this.ended !== undefined;
  }
  get uncertain() {
    return this.status === "unconfirmed";
  }

  stop(reason: "timed-out" | "stopped") {
    if (this.finished || this.stopReason) return;
    this.stopReason = reason;
    this.status = "stopping";
    this.abort.abort();
  }

  async wait(waitMs: number, signal: AbortSignal) {
    if (this.finished || !waitMs) return;
    await new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        this.waiters.delete(wake);
        signal.removeEventListener("abort", wake);
        resolve();
      };
      const timer = setTimeout(wake, waitMs);
      this.waiters.add(wake);
      signal.addEventListener("abort", wake, { once: true });
      if (signal.aborted) wake();
    });
  }

  async read(signal: AbortSignal, sample: boolean): Promise<ShellJobOutput> {
    const usage = sample && !this.finished ? await sampleJobResources(this.child.pid) : {};
    signal.throwIfAborted();
    const stdout = this.stdout.take(this.finished);
    const stderr = this.stderr.take(this.finished);
    return {
      jobId: this.id,
      status: this.status,
      exitCode: this.child.exitCode,
      signal: this.child.signalCode,
      ...omitUndefined({ error: this.error }),
      stdout: stdout.text,
      stderr: stderr.text,
      stdoutTruncated: stdout.truncated,
      stderrTruncated: stderr.truncated,
      stdoutBytes: this.stdout.total,
      stderrBytes: this.stderr.total,
      elapsedMs: Math.ceil((this.ended ?? performance.now()) - this.started),
      timeoutMs: this.timeoutMs,
      ...usage,
    };
  }
}

/** Create a Run-scoped noninteractive background shell. The host owns its cleanup.
 * @experimental
 */
export function createShellJobTool(options: ShellJobOptions): ShellJobTool {
  const maxTimeoutMs = requirePositiveIntegerOption(options.maxTimeoutMs, DEFAULT_SHELL_MAX_TIMEOUT_MS, "maxTimeoutMs");
  const timeoutMs = requirePositiveIntegerOption(
    options.defaultTimeoutMs,
    DEFAULT_SHELL_TIMEOUT_MS,
    "defaultTimeoutMs",
  );
  const maxBytes = requirePositiveIntegerOption(options.maxOutputBytes, 65_536, "maxOutputBytes");
  if (maxTimeoutMs > 2_147_483_647 || timeoutMs > maxTimeoutMs)
    throw new RangeError("Invalid shell job timeout limits");
  const host = options.execution.isolation.mode === "host";
  const profile = validateShellProfile(
    options.profile ?? (host ? createDefaultShellProfile() : createBashShellProfile()),
  );
  const jobs = new Map<string, Job>();
  const starting = new Set<{ runId: string; cancelled: boolean }>();
  let closed = false;
  const close = async (runId?: string) => {
    for (const start of starting) {
      if (runId === undefined || start.runId === runId) start.cancelled = true;
    }
    const targets = [...jobs.values()].filter((job) => runId === undefined || job.runId === runId);
    for (const job of targets) job.stop("stopped");
    await Promise.all(targets.map((job) => job.done));
    for (const job of targets) jobs.delete(job.id);
    if (targets.some((job) => job.uncertain))
      throw new CodingToolError(
        "CODING_EXECUTION_TERMINATION_FAILED",
        "shell_job: process tree termination unconfirmed",
      );
  };
  return {
    name: "shell_job",
    permissionVersion: "shell-job-v1",
    description:
      "Start a noninteractive background shell and get a jobId. Poll with jobId and optional waitMs for NEW output, or stop by jobId. Use timeoutMs on start for long commands. Jobs stop when this Run ends or yields, including delegation. Do not detach processes.",
    workspaceEffect: "write",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["start", "poll", "stop"] },
        command: { type: "string", description: "Required for start, using " + profile.displayName },
        timeoutMs: { type: "integer", minimum: 1, maximum: maxTimeoutMs },
        jobId: { type: "string", description: "Required for poll or stop" },
        waitMs: {
          type: "integer",
          minimum: 0,
          maximum: MAX_WAIT_MS,
          description: "Poll until exit or this wait expires (default 0)",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
    parse: (input) => parseInput(input, maxTimeoutMs),
    async execute(input, context) {
      const { signal, runId } = context;
      signal.throwIfAborted();
      if (input.action === "start") {
        if (closed) throw new CodingToolError("CODING_EXECUTION_CLOSED", "shell_job: tool closed");
        const start = { runId, cancelled: false };
        starting.add(start);
        let cwd: string;
        try {
          const { workspace } = await prepareShellCommand(input.command, options, profile, signal);
          cwd = workspace.absolute;
        } finally {
          starting.delete(start);
        }
        signal.throwIfAborted();
        if (closed || start.cancelled)
          throw new CodingToolError("CODING_EXECUTION_CLOSED", "shell_job: tool or Run closed");
        const active = [...jobs.values()].filter((job) => !job.finished || job.uncertain);
        if (active.length >= MAX_ACTIVE)
          throw new CodingToolError(
            "CODING_TOOL_COMMAND_FAILED",
            "shell_job: four jobs already active, poll or stop a job first",
          );
        if (jobs.size >= MAX_RECORDS) {
          const oldest = [...jobs.values()].find((job) => job.finished && !job.uncertain);
          if (oldest) jobs.delete(oldest.id);
        }
        const job = new Job(runId, input.timeoutMs ?? timeoutMs, maxBytes, signal, (abort) => {
          const child = options.execution.spawn(profile.executable, profile.args(input.command), {
            cwd,
            env: shellEnvironment(options),
            signal: abort,
          });
          if (host) child.stdin?.end();
          return child;
        });
        jobs.set(job.id, job);
        return job.read(signal, false);
      }
      const job = jobs.get(input.jobId);
      if (!job || job.runId !== runId)
        throw new CodingToolError("CODING_TOOL_INVALID_INPUT", "shell_job: unknown jobId for this Run");
      if (input.action === "stop") {
        job.stop("stopped");
        await job.done;
      } else await job.wait(input.waitMs ?? 0, signal);
      return job.read(signal, host);
    },
    closeRun: (runId) => close(runId),
    close: () => {
      closed = true;
      return close();
    },
  };
}

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep, posix, join } from "node:path";
import { omitUndefined } from "@sortedyuan/may/core";
import { CodingToolError } from "./errors.js";
import {
  getHostProcessCloseTimeoutMs,
  notifyHostChildAbandoned,
  terminateDetachedChildProcess,
} from "./process-termination.js";
import { resolveExistingWorkspacePath } from "./workspace-path.js";

const SECRET_ENV_KEY_PATTERN = /(?:TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|APIKEY)/iu;

function sanitizeInheritedEnvironment(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || SECRET_ENV_KEY_PATTERN.test(key)) continue;
    sanitized[key] = value;
  }
  return sanitized;
}

/** @experimental */
export type CodingExecutionIsolation =
  | { readonly mode: "host" }
  | {
      readonly mode: "container";
      readonly image: string;
      readonly network: "none";
      readonly memoryBytes: number;
      readonly cpuCount: number;
    };

/** @experimental */
export interface CodingExecutionEnvironment {
  readonly workspace: string;
  readonly isolation: CodingExecutionIsolation;
  readonly cachePath: string | undefined;
  spawn(
    command: string,
    args: readonly string[],
    options: {
      readonly cwd: string;
      readonly signal: AbortSignal;
      readonly env?: Readonly<Record<string, string>>;
      readonly stdin?: "cancel" | "pipe";
    },
  ): ChildProcess;
  toEnvironmentPath(hostPath: string): string;
  toHostPath(environmentPath: string): string | undefined;
  close(): Promise<void>;
}

const containerWorkspace = "/workspace";
const terminationChecks = new WeakMap<ChildProcess, () => Promise<boolean>>();

// A child close event can precede completion of the process-tree check.
export async function confirmedShellStop(child: ChildProcess): Promise<boolean> {
  return (await terminationChecks.get(child)?.()) ?? false;
}
const supervisor =
  'setsid "$@" </dev/null & pid=$!; (read -r cancel; kill -KILL -- -"$pid") <&0 & monitor=$!; wait "$pid"; status=$?; kill -KILL -- -"$pid" 2>/dev/null; kill "$monitor"; wait "$monitor" 2>/dev/null; while kill -0 -- -"$pid" 2>/dev/null; do sleep 0.01; done; exit "$status"';

interface ProcessRecord {
  readonly child: ChildProcess;
  readonly done: Promise<void>;
  readonly abandoned: Promise<void>;
  readonly isClosed: () => boolean;
  readonly stop: () => void;
  readonly stopping: Promise<void>[];
}

/** @experimental */
export async function openCodingExecutionEnvironment(options: {
  readonly workspace: string;
  readonly isolation: CodingExecutionIsolation;
  readonly signal?: AbortSignal;
  readonly cacheDirectory?: string;
}): Promise<CodingExecutionEnvironment> {
  options.signal?.throwIfAborted();
  const workspace = (await resolveExistingWorkspacePath(options.workspace, ".")).absolute;
  const isolation = Object.freeze({ ...options.isolation });
  const cacheDirectory = options.cacheDirectory === undefined ? undefined : resolve(options.cacheDirectory);
  if (cacheDirectory !== undefined) {
    await Promise.all(
      ["home", "xdg", "go-build", "run"].map((path) => mkdir(join(cacheDirectory, path), { recursive: true })),
    );
  }
  const cachePath = isolation.mode === "container" && cacheDirectory !== undefined ? "/may-cache" : cacheDirectory;
  const name = `may-${randomUUID()}`;
  if (isolation.mode === "container") {
    if (
      isolation.image.trim() === "" ||
      isolation.network !== "none" ||
      !Number.isSafeInteger(isolation.memoryBytes) ||
      isolation.memoryBytes <= 0 ||
      !Number.isFinite(isolation.cpuCount) ||
      isolation.cpuCount <= 0
    ) {
      throw new CodingToolError(
        "CODING_EXECUTION_INVALID_OPTIONS",
        "Container execution requires an image, network none, positive memoryBytes and cpuCount",
      );
    }
    await docker(["version", "--format", "{{.Server.Version}}"]);
    await docker(["image", "inspect", isolation.image]);
    options.signal?.throwIfAborted();
    let containerUser = "1000:1000";
    if (process.platform !== "win32") {
      const uid = process.getuid?.();
      const gid = process.getgid?.();
      if (uid === undefined || gid === undefined) {
        throw new CodingToolError(
          "CODING_EXECUTION_INVALID_OPTIONS",
          "Container execution requires a host UID and GID",
        );
      }
      containerUser = `${uid}:${gid}`;
    }
    await docker([
      "create",
      "--init",
      "--name",
      name,
      "--pull",
      "never",
      "--user",
      containerUser,
      "--read-only",
      "--tmpfs",
      "/tmp:rw,nosuid,nodev,size=67108864",
      "--network",
      "none",
      "--memory",
      String(isolation.memoryBytes),
      "--memory-swap",
      String(isolation.memoryBytes),
      "--cpus",
      String(isolation.cpuCount),
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--mount",
      `type=bind,source=${workspace},target=${containerWorkspace}`,
      ...(cacheDirectory === undefined ? [] : ["--mount", `type=bind,source=${cacheDirectory},target=/may-cache`]),
      "--workdir",
      containerWorkspace,
      "--entrypoint",
      "bash",
      isolation.image,
      "-c",
      "trap 'exit 0' TERM INT; while :; do sleep 2147483647 & wait $!; done",
    ]);
    let started = false;
    try {
      await docker(["start", name]);
      started = true;
    } finally {
      if (!started) await docker(["rm", "--force", name]);
    }
  }
  const records = new Set<ProcessRecord>();
  const terminations = new Set<Promise<void>>();
  let terminationFailure: unknown;
  let closed = false;
  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    closed = true;
    options.signal?.removeEventListener("abort", abort);
    closePromise = (async () => {
      let containerRemoved = false;
      const removeContainer = async () => {
        if (isolation.mode !== "container" || containerRemoved) return;
        containerRemoved = true;
        await docker(["rm", "--force", name]);
      };
      try {
        const active = [...records];
        for (const record of active) record.stop();
        await Promise.all(active.flatMap((record) => record.stopping));
        if (isolation.mode === "container" && terminationFailure !== undefined) {
          await removeContainer();
        }
        await Promise.all(
          active.map(async (record) => {
            await Promise.race([record.done, record.abandoned]);
            await Promise.all(record.stopping);
          }),
        );
        await Promise.all(terminations);
      } finally {
        await removeContainer();
      }
      if (terminationFailure !== undefined) throw terminationFailure;
    })();
    return closePromise;
  };
  let abortFailure: unknown;
  const abort = () => {
    close().then(undefined, (error: unknown) => {
      abortFailure = error;
    });
  };
  const environment: CodingExecutionEnvironment = {
    workspace,
    isolation,
    cachePath,
    toEnvironmentPath(hostPath) {
      const path = relative(workspace, resolve(hostPath));
      if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) {
        throw new CodingToolError("CODING_TOOL_PATH_OUTSIDE_WORKSPACE", "Path is outside the workspace");
      }
      return isolation.mode === "host" ? hostPath : posix.join(containerWorkspace, path.split(sep).join("/"));
    },
    toHostPath(environmentPath) {
      if (isolation.mode === "host") {
        if (!isAbsolute(environmentPath)) return undefined;
        const path = relative(workspace, environmentPath);
        return path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path) ? undefined : environmentPath;
      }
      if (!posix.isAbsolute(environmentPath)) return undefined;
      const path = posix.relative(containerWorkspace, posix.normalize(environmentPath));
      if (path === ".." || path.startsWith("../") || posix.isAbsolute(path)) return undefined;
      return resolve(workspace, ...path.split("/"));
    },
    spawn(command, args, spawnOptions) {
      if (closed) throw new CodingToolError("CODING_EXECUTION_CLOSED", "Execution environment is closed");
      spawnOptions.signal.throwIfAborted();
      const path = relative(workspace, realpathSync(resolve(spawnOptions.cwd)));
      if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) {
        throw new CodingToolError("CODING_TOOL_PATH_OUTSIDE_WORKSPACE", "Execution cwd is outside the workspace");
      }
      const containerCwd = path === "" ? containerWorkspace : `${containerWorkspace}/${path.split(sep).join("/")}`;
      const dockerArgs = ["exec", "--interactive", "--workdir", containerCwd];
      const containerEnv = {
        ...(cachePath === undefined
          ? {}
          : { HOME: `${cachePath}/home`, XDG_CACHE_HOME: `${cachePath}/xdg`, GOCACHE: `${cachePath}/go-build` }),
        GOFLAGS: "-mod=readonly",
        GOPROXY: "off",
        CARGO_NET_OFFLINE: "true",
        ...spawnOptions.env,
      };
      for (const [key, value] of Object.entries(containerEnv)) dockerArgs.push("--env", `${key}=${value}`);
      const pipe = spawnOptions.stdin === "pipe";
      if (isolation.mode === "container" && pipe && cachePath === undefined) {
        throw new CodingToolError("CODING_EXECUTION_INVALID_OPTIONS", "Container stdin pipe requires cacheDirectory");
      }
      const pidFileName = `${randomUUID()}.pid`;
      const pidfile = `${cachePath}/run/${pidFileName}`;
      const hostPidfile = cacheDirectory === undefined ? undefined : join(cacheDirectory, "run", pidFileName);
      if (pipe) {
        dockerArgs.push(name, "setsid", "sh", "-c", 'echo $$ > "$0"; exec "$@"', pidfile, command, ...args);
      } else {
        dockerArgs.push(name, "bash", "-c", supervisor, "may-exec", command, ...args);
      }
      const child =
        isolation.mode === "host"
          ? spawn(
              command,
              [...args],
              omitUndefined({
                cwd: spawnOptions.cwd,
                env: spawnOptions.env ?? sanitizeInheritedEnvironment(),
                detached: process.platform !== "win32",
                windowsHide: true,
                stdio: "pipe" as const,
              }),
            )
          : spawn("docker", dockerArgs, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      let abandonDone!: () => void;
      const abandoned = new Promise<void>((resolveAbandon) => {
        abandonDone = resolveAbandon;
      });
      const stopping: Promise<void>[] = [];
      child.stdin?.on("error", (error: Error) => {
        terminationFailure ??= error;
      });
      let stopped = false;
      let childClosed = false;
      let failedToStop = false;
      terminationChecks.set(child, async () => {
        await Promise.all(stopping);
        return stopped && childClosed && !failedToStop;
      });
      const stop = () => {
        if (isolation.mode === "container") {
          if (stopped || childClosed) return;
          stopped = true;
          const totalBudgetMs = getHostProcessCloseTimeoutMs();
          const deadline = performance.now() + totalBudgetMs;
          let killStep: Promise<void>;
          if (child.exitCode !== null || child.signalCode !== null) {
            killStep = Promise.resolve();
          } else if (pipe) {
            killStep = docker(
              [
                "exec",
                name,
                "sh",
                "-c",
                'f=$1; count=0; while [ ! -s "$f" ]; do count=$((count+1)); [ "$count" -lt 100 ] || exit 1; sleep 0.05; done; kill -KILL -- -"$(cat "$f")"',
                "may-stop",
                pidfile,
              ],
              Math.min(5000, totalBudgetMs),
            );
          } else {
            child.stdin?.end("cancel\n");
            killStep = Promise.resolve();
          }
          const termination = killStep
            .then(async () => {
              const remainingMs = Math.max(1, deadline - performance.now());
              await waitForRecordClose(record, remainingMs, "Container", (error) => {
                failedToStop = true;
                terminationFailure ??= error;
                records.delete(record);
                abandonDone();
              });
            })
            .catch((error: unknown) => {
              failedToStop = true;
              terminationFailure ??= error;
              abandonChild(child, error);
              records.delete(record);
              abandonDone();
            });
          stopping.push(termination);
          terminations.add(termination);
        } else {
          if (stopped || childClosed) return;
          stopped = true;
          const totalBudgetMs = getHostProcessCloseTimeoutMs();
          const deadline = performance.now() + totalBudgetMs;
          const termination = terminateDetachedChildProcess(child, totalBudgetMs)
            .then(async (confirmed) => {
              if (!confirmed) failedToStop = true;
              const remainingMs = Math.max(1, deadline - performance.now());
              await waitForRecordClose(record, remainingMs, "Host", (error) => {
                failedToStop = true;
                terminationFailure ??= error;
                records.delete(record);
                abandonDone();
              });
            })
            .catch((error: unknown) => {
              failedToStop = true;
              terminationFailure ??= error;
              abandonChild(child, error);
              records.delete(record);
              abandonDone();
            });
          stopping.push(termination);
          terminations.add(termination);
        }
      };
      const done = new Promise<void>((resolveDone) => {
        child.once("error", (error) => {
          terminationFailure ??= error;
        });
        child.once("close", () => {
          childClosed = true;
          spawnOptions.signal.removeEventListener("abort", stop);
          records.delete(record);
          if (isolation.mode === "container" && pipe) {
            const cleanup = Promise.all(stopping).then(() =>
              closed && hostPidfile !== undefined
                ? rm(hostPidfile, { force: true })
                : docker(["exec", name, "rm", "-f", pidfile]),
            );
            const completion = cleanup.catch((error: unknown) => {
              terminationFailure ??= error;
            });
            terminations.add(completion);
            completion.then(resolveDone, resolveDone);
          } else resolveDone();
        });
      });
      const record = { child, done, abandoned, isClosed: () => childClosed, stop, stopping };
      records.add(record);
      spawnOptions.signal.addEventListener("abort", stop, { once: true });
      if (spawnOptions.signal.aborted) stop();
      return child;
    },
    async close() {
      await close();
      if (abortFailure !== undefined) throw abortFailure;
    },
  };
  options.signal?.addEventListener("abort", abort, { once: true });
  if (isolation.mode === "container") {
    const probe = environment.spawn(
      "bash",
      ["-c", "command -v bash && command -v git && command -v rg && command -v setsid"],
      { cwd: workspace, signal: options.signal ?? new AbortController().signal },
    );
    let ready = false;
    try {
      const result = await processResult(probe);
      if (result.code !== 0)
        throw new CodingToolError(
          "CODING_EXECUTION_IMAGE_INVALID",
          `Container image must provide bash, git, rg, and setsid: ${result.stderr}`,
        );
      ready = true;
    } finally {
      if (!ready) await close();
    }
  }
  if (options.signal?.aborted) {
    await environment.close();
    options.signal.throwIfAborted();
  }
  options.signal?.removeEventListener("abort", abort);
  return environment;
}

function abandonChild(child: ChildProcess, error?: unknown): void {
  child.stdin?.destroy();
  child.stdout?.destroy();
  child.stderr?.destroy();
  child.unref();
  notifyHostChildAbandoned(child, error);
}

async function waitForRecordClose(
  record: ProcessRecord,
  timeoutMs: number,
  label: "Host" | "Container",
  onTimeout: (error: CodingToolError) => void,
): Promise<void> {
  if (record.isClosed()) return;
  const limitMs = Math.max(1, Math.ceil(timeoutMs));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      record.done,
      record.abandoned,
      new Promise<void>((resolveTimeout) => {
        timer = setTimeout(() => {
          const timeoutError = new CodingToolError(
            "CODING_EXECUTION_TERMINATION_TIMEOUT",
            `${label} process ${String(record.child.pid)} pipes did not close within ${limitMs}ms`,
          );
          abandonChild(record.child, timeoutError);
          onTimeout(timeoutError);
          resolveTimeout();
        }, limitMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function docker(args: readonly string[], timeout?: number): Promise<void> {
  const result = await processResult(
    spawn("docker", [...args], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      ...omitUndefined({ timeout }),
    }),
  );
  if (result.code !== 0)
    throw new CodingToolError("CODING_EXECUTION_DOCKER_FAILED", `docker ${args[0]} failed: ${result.stderr}`);
}

function processResult(child: ChildProcess): Promise<{ readonly code: number | null; readonly stderr: string }> {
  return new Promise((resolveResult, rejectResult) => {
    let stderr = "";
    child.stdout?.resume();
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", (error) =>
      rejectResult(
        new CodingToolError("CODING_EXECUTION_DOCKER_FAILED", `Unable to start Docker: ${error.message}`, {
          cause: error,
        }),
      ),
    );
    child.once("close", (code) => resolveResult({ code, stderr }));
  });
}

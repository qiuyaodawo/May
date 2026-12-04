import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DesktopWorkspaceEntry, HostRunStatus, WorkspaceRuntimeSummary } from "../shared/types.js";
import { resolveHostSpawnSpec, terminateHostProcess } from "./host-process.js";

export interface ManagedHostTarget {
  readonly workspaceId: string;
  readonly url: string;
  readonly token: string;
  readonly hostId: string;
}

export interface HostSupervisorOptions {
  readonly resolveBinary?: () => string;
  readonly extraArgs?: readonly string[];
  readonly maxActiveHosts?: () => number;
  readonly startupTimeoutMs?: number;
  readonly shutdownTimeoutMs?: number;
  readonly useElectronNode?: boolean;
  readonly onStateChange?: (states: readonly WorkspaceRuntimeSummary[]) => void;
}

interface ManagedHostRecord {
  readonly workspaceId: string;
  readonly workspacePath: string;
  readonly child: ChildProcess;
  readonly token: string;
  readonly logs: string[];
  status: HostRunStatus;
  url?: string | undefined;
  hostId?: string | undefined;
  error?: string | undefined;
  timeoutError?: string | undefined;
  lastTouchedAt: number;
  stopping: boolean;
  readonly exited: Promise<void>;
  readyPromise?: Promise<ManagedHostTarget> | undefined;
}

const MAX_LOG_LINES = 200;
const MAX_STDOUT_BUFFER_BYTES = 64 * 1024;

export function defaultMaybeCodeBinary(): string {
  const envOverride = process.env.MAYBECODE_BIN?.trim();
  if (envOverride) return resolve(envOverride);
  const here = dirname(fileURLToPath(import.meta.url));
  const monorepoBin = resolve(here, "../../../maybecode/dist/bin.js");
  if (existsSync(monorepoBin)) return monorepoBin;
  return "maybecode";
}

function appendLog(logs: string[], prefix: string, chunk: string): void {
  for (const rawLine of chunk.split(/\r?\n/u)) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    logs.push(`${prefix}${line.slice(0, 1000)}`);
    if (logs.length > MAX_LOG_LINES) logs.shift();
  }
}

function parseReadyLine(line: string): { readonly url: string; readonly hostId: string } | undefined {
  if (!line.startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const record = parsed as Record<string, unknown>;
    if (record.type === "maybecode.web.ready" && typeof record.url === "string" && typeof record.hostId === "string") {
      const parsedUrl = new URL(record.url);
      if (parsedUrl.protocol !== "http:" || parsedUrl.hostname !== "127.0.0.1") return undefined;
      return { url: parsedUrl.origin, hostId: record.hostId };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function isValidIdleStatus(raw: unknown, expectedHostId: string): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const status = raw as Record<string, unknown>;
  if (
    status.version !== 1 ||
    status.hostId !== expectedHostId ||
    typeof status.activeRun !== "boolean" ||
    !Array.isArray(status.interactionIds) ||
    !status.interactionIds.every((item): item is string => typeof item === "string")
  ) {
    return false;
  }
  return !status.activeRun && status.interactionIds.length === 0;
}

function isValidIdleSnapshot(raw: unknown, expectedHostId: string): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const snapshot = raw as Record<string, unknown>;
  if (snapshot.version !== 1 || snapshot.hostId !== expectedHostId) return false;
  if (!Array.isArray(snapshot.interactions) || !Array.isArray(snapshot.commands)) return false;
  if (!snapshot.commands.every((item): item is string => typeof item === "string")) return false;
  if (
    !snapshot.interactions.every(
      (item) =>
        Boolean(item) &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        typeof (item as Record<string, unknown>).id === "string",
    )
  ) {
    return false;
  }
  const controls = snapshot.controls;
  if (controls !== undefined) {
    if (!controls || typeof controls !== "object" || Array.isArray(controls)) return false;
    const busy = (controls as Record<string, unknown>).busy;
    if (typeof busy !== "boolean" || busy) return false;
  }
  if (snapshot.interactions.length > 0) return false;
  if (snapshot.commands.includes("run.cancel")) return false;
  return true;
}

export async function inspectHostIdle(target: ManagedHostTarget): Promise<boolean> {
  try {
    const statusRes = await fetch(`${target.url}/api/ui/status`, {
      headers: { authorization: `Bearer ${target.token}` },
      redirect: "error",
      signal: AbortSignal.timeout(3_000),
    });
    if (statusRes.ok) {
      return isValidIdleStatus(await statusRes.json(), target.hostId);
    }
    if (statusRes.status !== 404) return false;

    const snapshotRes = await fetch(`${target.url}/api/ui/snapshot`, {
      headers: { authorization: `Bearer ${target.token}` },
      redirect: "error",
      signal: AbortSignal.timeout(3_000),
    });
    if (!snapshotRes.ok) return false;
    return isValidIdleSnapshot(await snapshotRes.json(), target.hostId);
  } catch {
    return false;
  }
}

/**
 * Supervises isolated local `maybecode --ui web --port 0 --ready-json` host processes per workspace.
 * Serializes capacity checks and startup slot reservations, evicts only confirmed-idle hosts,
 * shuts down gracefully via stdin EOF before falling back to hard kill, and keeps control tokens in memory only.
 */
export class HostSupervisor {
  private readonly hosts = new Map<string, ManagedHostRecord>();
  private readonly startupTimeoutMs: number;
  private readonly shutdownTimeoutMs: number;
  private readonly useElectronNode: boolean;
  private slotTail: Promise<void> = Promise.resolve();
  private closingAll = false;

  constructor(private readonly options: HostSupervisorOptions = {}) {
    this.startupTimeoutMs = options.startupTimeoutMs ?? 30_000;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? 5_000;
    this.useElectronNode = options.useElectronNode ?? Boolean(process.versions.electron);
  }

  getTarget(workspaceId: string): ManagedHostTarget | undefined {
    const record = this.hosts.get(workspaceId);
    if (!record || record.status !== "running" || !record.url || !record.hostId) return undefined;
    return { workspaceId, url: record.url, token: record.token, hostId: record.hostId };
  }

  listSummaries(): readonly WorkspaceRuntimeSummary[] {
    return [...this.hosts.values()].map((record) => this.toSummary(record));
  }

  readLogs(workspaceId: string): readonly string[] {
    return [...(this.hosts.get(workspaceId)?.logs ?? [])];
  }

  private toSummary(record: ManagedHostRecord): WorkspaceRuntimeSummary {
    return {
      workspaceId: record.workspaceId,
      status: record.status,
      ...(record.hostId === undefined ? {} : { hostId: record.hostId }),
      ...(record.status === "running" ? { proxyPath: `/hosts/${encodeURIComponent(record.workspaceId)}` } : {}),
      ...(record.error === undefined ? {} : { error: record.error }),
    };
  }

  private notify(): void {
    this.options.onStateChange?.(this.listSummaries());
  }

  private withSlotLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.slotTail.catch(() => undefined).then(fn);
    this.slotTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async ensureStarted(workspace: DesktopWorkspaceEntry): Promise<WorkspaceRuntimeSummary> {
    const existingImmediate = this.hosts.get(workspace.id);
    if (
      existingImmediate &&
      (existingImmediate.status === "running" || existingImmediate.status === "starting") &&
      !existingImmediate.stopping
    ) {
      existingImmediate.lastTouchedAt = Date.now();
      if (existingImmediate.readyPromise) await existingImmediate.readyPromise;
      return this.toSummary(existingImmediate);
    }

    const record = await this.withSlotLock(async () => {
      if (this.closingAll) throw new Error("桌面客户端正在退出，无法启动新工作区宿主。");
      const existing = this.hosts.get(workspace.id);
      if (existing && (existing.status === "running" || existing.status === "starting") && !existing.stopping) {
        existing.lastTouchedAt = Date.now();
        return existing;
      }

      await this.evictIfNeeded(workspace.id);
      return this.spawnAndRegister(workspace);
    });

    if (record.readyPromise) await record.readyPromise;
    return this.toSummary(record);
  }

  private spawnAndRegister(workspace: DesktopWorkspaceEntry): ManagedHostRecord {
    const token = randomBytes(32).toString("base64url");
    const binary = this.options.resolveBinary ? this.options.resolveBinary() : defaultMaybeCodeBinary();
    const baseArgs = ["--ui", "web", "--port", "0", "--ready-json", ...(this.options.extraArgs ?? []), workspace.path];
    const spec = resolveHostSpawnSpec({
      binary,
      baseArgs,
      token,
      useElectronNode: this.useElectronNode,
    });

    const child = spawn(spec.command, spec.args, {
      cwd: workspace.path,
      env: spec.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: spec.detached,
      ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });

    let resolveExit: () => void = () => undefined;
    const exited = new Promise<void>((resolvePromise) => {
      resolveExit = resolvePromise;
    });

    const record: ManagedHostRecord = {
      workspaceId: workspace.id,
      workspacePath: workspace.path,
      child,
      token,
      logs: [],
      status: "starting",
      lastTouchedAt: Date.now(),
      stopping: false,
      exited,
    };
    this.hosts.set(workspace.id, record);
    this.notify();

    let stdoutBuffer = "";
    let settled = false;
    let resolveReady: (target: ManagedHostTarget) => void = () => undefined;
    let rejectReady: (error: Error) => void = () => undefined;
    const readyPromise = new Promise<ManagedHostTarget>((resolvePromise, rejectPromise) => {
      resolveReady = resolvePromise;
      rejectReady = rejectPromise;
    });
    // Ensure early startup timeout/error rejections before caller awaits `readyPromise` never trigger unhandledRejection.
    readyPromise.catch(() => undefined);
    record.readyPromise = readyPromise;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const err = new Error("MaybeCode 本地宿主启动超时，请查看宿主日志或模型配置。");
      record.timeoutError = err.message;
      record.stopping = true;
      record.status = "error";
      record.error = err.message;
      this.notify();
      rejectReady(err);
      this.withSlotLock(async () => {
        await this.stopRecord(record);
      }).catch(() => undefined);
    }, this.startupTimeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdoutBuffer += chunk;
      let newlineIndex = stdoutBuffer.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = stdoutBuffer.slice(0, newlineIndex).trim();
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        if (line) {
          const ready = parseReadyLine(line);
          if (ready && !settled) {
            settled = true;
            clearTimeout(timer);
            record.url = ready.url;
            record.hostId = ready.hostId;
            record.status = "running";
            record.error = undefined;
            record.logs.push(`[ready] ${ready.url} (${ready.hostId})`);
            this.notify();
            resolveReady({ workspaceId: workspace.id, url: ready.url, token, hostId: ready.hostId });
          } else {
            appendLog(record.logs, "[out] ", line);
          }
        }
        newlineIndex = stdoutBuffer.indexOf("\n");
      }
      if (stdoutBuffer.length > MAX_STDOUT_BUFFER_BYTES) {
        appendLog(record.logs, "[out] ", stdoutBuffer.slice(0, 1000));
        stdoutBuffer = "";
      }
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      appendLog(record.logs, "[err] ", chunk);
    });

    child.once("error", (error) => {
      record.logs.push(`[spawn-error] ${error.message}`);
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        record.status = "error";
        record.error = `无法启动 MaybeCode 宿主：${error.message}`;
        if (this.hosts.get(record.workspaceId) === record) this.notify();
        rejectReady(new Error(record.error));
      }
      resolveExit();
    });

    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      if (record.timeoutError !== undefined) {
        record.status = "error";
        record.error = record.timeoutError;
      } else if (!record.stopping) {
        const tail = record.logs.slice(-4).join(" | ");
        const message = tail || `MaybeCode 宿主已退出（code=${code ?? "null"}, signal=${signal ?? "none"}）。`;
        record.status = "error";
        record.error = message;
        if (!settled) {
          settled = true;
          rejectReady(new Error(message));
        }
      } else {
        record.status = "stopped";
        record.error = undefined;
        if (!settled) {
          settled = true;
          rejectReady(new Error("宿主已停止。"));
        }
      }
      if (this.hosts.get(record.workspaceId) === record) {
        this.notify();
      }
      resolveExit();
    });

    return record;
  }

  async stop(workspaceId: string): Promise<void> {
    await this.withSlotLock(async () => {
      const record = this.hosts.get(workspaceId);
      if (!record) return;
      await this.stopRecord(record);
      if (this.hosts.get(workspaceId) === record) this.hosts.delete(workspaceId);
      this.notify();
    });
  }

  async restart(workspace: DesktopWorkspaceEntry): Promise<WorkspaceRuntimeSummary> {
    await this.stop(workspace.id);
    return this.ensureStarted(workspace);
  }

  async stopAll(): Promise<void> {
    this.closingAll = true;
    await this.withSlotLock(async () => {
      const records = [...this.hosts.values()];
      await Promise.allSettled(records.map((record) => this.stopRecord(record)));
      this.hosts.clear();
      this.notify();
    });
    this.closingAll = false;
  }

  private activeCountExcluding(targetWorkspaceId: string): number {
    let count = 0;
    for (const record of this.hosts.values()) {
      if (record.workspaceId === targetWorkspaceId) continue;
      if (!record.stopping && (record.status === "running" || record.status === "starting")) count += 1;
    }
    return count;
  }

  private async evictIfNeeded(targetWorkspaceId: string): Promise<void> {
    const limit = Math.max(1, this.options.maxActiveHosts?.() ?? 4);
    const activeCount = this.activeCountExcluding(targetWorkspaceId);
    const needed = activeCount - (limit - 1);
    if (needed <= 0) return;

    const candidates = [...this.hosts.values()]
      .filter((record) => record.workspaceId !== targetWorkspaceId && record.status === "running" && !record.stopping)
      .sort((a, b) => a.lastTouchedAt - b.lastTouchedAt);

    // Phase 1: verify enough idle capacity exists before terminating any host.
    const planned: ManagedHostRecord[] = [];
    for (const candidate of candidates) {
      if (planned.length >= needed) break;
      if (!candidate.url || !candidate.hostId) continue;
      const idle = await inspectHostIdle({
        workspaceId: candidate.workspaceId,
        url: candidate.url,
        token: candidate.token,
        hostId: candidate.hostId,
      });
      if (idle) planned.push(candidate);
    }

    if (planned.length < needed) {
      throw new Error(
        `活跃工作区宿主已达上限（${limit} 个），且运行中的工作区均有正在执行的任务、待处理审批或正在启动。请等待完成、手动停止空闲宿主，或在设置中调高最大宿主数。`,
      );
    }

    // Phase 2: stop the confirmed-idle hosts required to satisfy the slot budget.
    for (const candidate of planned) {
      await this.stopRecord(candidate);
      if (this.hosts.get(candidate.workspaceId) === candidate) this.hosts.delete(candidate.workspaceId);
      this.notify();
    }
  }

  private async stopRecord(record: ManagedHostRecord): Promise<void> {
    if (record.child.exitCode !== null || record.child.signalCode !== null) {
      record.stopping = true;
      if (record.timeoutError === undefined) {
        record.status = "stopped";
      }
      return;
    }
    record.stopping = true;
    await terminateHostProcess(record.child, record.exited, this.shutdownTimeoutMs);
  }
}

import { readFile } from "node:fs/promises";
import { withFileAccess } from "@sortedyuan/may/storage";
import { resolveConfigTargetPath, writeDurableIfUnchanged } from "./config-file-write.js";

const writes = new Map<string, Promise<unknown>>();
const reads = new Map<string, Set<Promise<void>>>();
let enqueueChain: Promise<void> = Promise.resolve();
let writeEpoch = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMaybeClawConfig(original: string): Record<string, unknown> & {
  apps: Record<string, unknown> & { maybeclaw: Record<string, unknown> };
} {
  let config: unknown;
  try {
    config = JSON.parse(original);
  } catch {
    throw new Error("配置文件需要有效的 JSON。");
  }
  if (!isRecord(config) || !isRecord(config.apps) || !isRecord(config.apps.maybeclaw)) {
    throw new Error("MaybeClaw 配置不存在。");
  }
  return config as Record<string, unknown> & {
    apps: Record<string, unknown> & { maybeclaw: Record<string, unknown> };
  };
}

export function gatewayConfigurationWriteEpoch(): number {
  return writeEpoch;
}

export function readGatewayConfiguration<T>(
  path: string,
  action: (raw: Record<string, unknown>) => Promise<T> | T,
): Promise<T> {
  const priorEnqueue = enqueueChain;
  let releaseEnqueue: () => void = () => {};
  enqueueChain = new Promise<void>((resolve) => {
    releaseEnqueue = resolve;
  });
  return (async () => {
    let key: string;
    let job: Promise<T>;
    let settled: Promise<void>;
    let activeReads: Set<Promise<void>>;
    try {
      await priorEnqueue;
      key = await resolveConfigTargetPath(path);
      const priorWrite = writes.get(key) ?? Promise.resolve();
      job = priorWrite.then(() =>
        withFileAccess(key, "shared", async () => {
          const original = await readFile(key, "utf8");
          const config = parseMaybeClawConfig(original);
          return action(config.apps.maybeclaw);
        }),
      );
      settled = job.then(
        () => {},
        () => {},
      );
      activeReads = reads.get(key) ?? new Set<Promise<void>>();
      activeReads.add(settled);
      reads.set(key, activeReads);
    } finally {
      releaseEnqueue();
    }
    return job.finally(() => {
      activeReads.delete(settled);
      if (activeReads.size === 0 && reads.get(key) === activeReads) reads.delete(key);
    });
  })();
}

export function withGatewayConfiguration<T>(
  path: string,
  action: (raw: Record<string, unknown>, save: () => Promise<void>) => Promise<T>,
): Promise<T> {
  writeEpoch += 1;
  // Reserve enqueue order synchronously before async canonical-path resolution so
  // concurrent callers always execute in strict FIFO call order (even across symlinks).
  const priorEnqueue = enqueueChain;
  let releaseEnqueue: () => void = () => {};
  enqueueChain = new Promise<void>((resolve) => {
    releaseEnqueue = resolve;
  });
  return (async () => {
    let key: string;
    let job: Promise<T>;
    let settled: Promise<void>;
    try {
      await priorEnqueue;
      key = await resolveConfigTargetPath(path);
      const priorOps: Promise<unknown>[] = [];
      const priorWrite = writes.get(key);
      if (priorWrite) priorOps.push(priorWrite);
      const priorReads = reads.get(key);
      if (priorReads) priorOps.push(...priorReads);
      job = Promise.allSettled(priorOps).then(() =>
        withFileAccess(key, "exclusive", async () => {
          const original = await readFile(key, "utf8");
          const config = parseMaybeClawConfig(original);
          return action(config.apps.maybeclaw, async () => {
            const serialized = JSON.stringify(config, null, 2) + "\n";
            await writeDurableIfUnchanged(key, serialized, async () => {
              if ((await readFile(key, "utf8")) !== original) {
                throw new Error("配置已被其他操作修改，请刷新后重试。");
              }
            });
          });
        }),
      );
      settled = job.then(
        () => {},
        () => {},
      );
      writes.set(key, settled);
    } finally {
      releaseEnqueue();
    }
    return job.finally(() => {
      if (writes.get(key) === settled) writes.delete(key);
    });
  })();
}

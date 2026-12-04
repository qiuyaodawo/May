import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { lstat, open, readFile, rename, rm, stat, type FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { hostname } from "node:os";
import { tryLock, unlock } from "fs-native-extensions";
import writeFileAtomic from "write-file-atomic";
import { hasErrorCode } from "./errors.js";
import { withFileAccess } from "./file-access.js";

/** @experimental */
export interface FileLock {
  readonly path: string;
  /** Reject when the lock path no longer refers to the locked file, for example after a rename. */
  assertHeld(): Promise<void>;
  release(): Promise<void>;
}

/**
 * Process-exclusive writer lock backed by an OS file lock. The OS releases it when the
 * owner exits, so a lock file left by a crashed process never blocks the next owner.
 * Owner metadata in `<path>.owner` is informational and only used in conflict errors.
 * @experimental
 */
export async function acquireFileLock(path: string): Promise<FileLock> {
  const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW;
  const file = await open(path, constants.O_CREAT | constants.O_RDWR | noFollow, 0o600);
  let locked = false;
  try {
    const info = await file.stat({ bigint: true });
    const current = await lstat(path, { bigint: true });
    if (
      !info.isFile() ||
      info.nlink !== 1n ||
      !current.isFile() ||
      current.isSymbolicLink() ||
      info.dev !== current.dev ||
      info.ino !== current.ino
    ) {
      throw new Error(`Lock path must be an unchanged regular file without symbolic links: ${path}`);
    }
    locked = tryLock(file.fd, 0, 0, { shared: false });
    if (!locked) {
      throw Object.assign(new Error(`Lock is held by another owner: ${path}${await describeOwner(path)}`), {
        code: "ELOCKED",
      });
    }
    await writeFileAtomic(
      `${path}.owner`,
      JSON.stringify({ pid: process.pid, hostname: hostname(), createdAt: new Date().toISOString() }),
      { mode: 0o600 },
    );
  } catch (error) {
    try {
      if (locked) unlock(file.fd, 0, 0);
    } finally {
      await file.close();
    }
    throw error;
  }
  let releasing: Promise<void> | undefined;
  return {
    path,
    async assertHeld() {
      if (releasing !== undefined) throw new Error(`Lock has been released: ${path}`);
      const owned = await file.stat({ bigint: true });
      const current = await lstat(path, { bigint: true });
      if (
        !current.isFile() ||
        current.isSymbolicLink() ||
        current.nlink !== 1n ||
        current.dev !== owned.dev ||
        current.ino !== owned.ino
      ) {
        throw new Error(`Lock ownership changed: ${path}`);
      }
    },
    release: () =>
      (releasing ??= (async () => {
        try {
          unlock(file.fd, 0, 0);
        } finally {
          await file.close();
        }
      })()),
  };
}

/** @experimental */
export interface FileLockSync {
  readonly path: string;
  release(): void;
}

/** Synchronous form of acquireFileLock for hosts built on synchronous storage such as node:sqlite.
 * @experimental
 */
export function acquireFileLockSync(path: string): FileLockSync {
  const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW;
  const file = openSync(path, constants.O_CREAT | constants.O_RDWR | noFollow, 0o600);
  let locked = false;
  try {
    const info = fstatSync(file, { bigint: true });
    const current = lstatSync(path, { bigint: true });
    if (
      !info.isFile() ||
      info.nlink !== 1n ||
      !current.isFile() ||
      current.isSymbolicLink() ||
      info.dev !== current.dev ||
      info.ino !== current.ino
    ) {
      throw new Error(`Lock path must be an unchanged regular file without symbolic links: ${path}`);
    }
    locked = tryLock(file, 0, 0, { shared: false });
    if (!locked) {
      throw Object.assign(new Error(`Lock is held by another owner: ${path}${describeOwnerSync(path)}`), {
        code: "ELOCKED",
      });
    }
    writeFileAtomic.sync(
      `${path}.owner`,
      JSON.stringify({ pid: process.pid, hostname: hostname(), createdAt: new Date().toISOString() }),
      { mode: 0o600 },
    );
  } catch (error) {
    try {
      if (locked) unlock(file, 0, 0);
    } finally {
      closeSync(file);
    }
    throw error;
  }
  let released = false;
  return {
    path,
    release() {
      if (released) return;
      released = true;
      try {
        unlock(file, 0, 0);
      } finally {
        closeSync(file);
      }
    },
  };
}

function describeOwnerSync(path: string): string {
  try {
    return ` (owner: ${readFileSync(`${path}.owner`, "utf8").slice(0, 512)})`;
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return "";
    throw error;
  }
}

async function describeOwner(path: string): Promise<string> {
  let text: string;
  try {
    text = await readFile(`${path}.owner`, "utf8");
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return "";
    throw error;
  }
  return ` (owner: ${text.slice(0, 512)})`;
}

/** @experimental */
export async function syncDirectory(path: string): Promise<void> {
  // Windows does not provide POSIX directory fsync through Node.
  if (process.platform === "win32") return;
  const directory = await open(path, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

/** @experimental */
export interface DurableWriteOptions {
  readonly mode?: number;
  readonly signal?: AbortSignal;
  readonly preserveMode?: boolean;
  readonly beforeReplace?: () => void | Promise<void>;
}

/** @experimental */
export class FileDurabilityError extends Error {
  constructor(
    readonly path: string,
    cause: unknown,
  ) {
    super(`File replaced but directory synchronization failed: ${path}`, { cause });
    this.name = "FileDurabilityError";
  }
}

/** @experimental */
export async function writeFileDurable(
  path: string,
  contents: string | Buffer,
  modeOrOptions: number | DurableWriteOptions = 0o600,
): Promise<void> {
  const options = typeof modeOrOptions === "number" ? { mode: modeOrOptions } : modeOrOptions;
  options.signal?.throwIfAborted();
  const mode = options.preserveMode
    ? await stat(path).then(
        (info) => info.mode & 0o777,
        (error: unknown) => {
          if (!hasErrorCode(error, "ENOENT")) throw error;
          return undefined;
        },
      )
    : undefined;
  const directory = dirname(path);
  const temporary = join(directory, `.${basename(path)}.${randomUUID()}.pending`);
  const createMode = options.mode ?? 0o600;
  const file = await open(temporary, "wx", mode ?? createMode);
  let replaced = false;
  try {
    try {
      await file.writeFile(contents, { signal: options.signal });
      if (mode !== undefined || !options.preserveMode) await file.chmod(mode ?? createMode);
      await file.sync();
    } finally {
      await file.close();
    }
    await options.beforeReplace?.();
    options.signal?.throwIfAborted();
    await rename(temporary, path);
    replaced = true;
    try {
      await syncDirectory(directory);
    } catch (error) {
      throw new FileDurabilityError(path, error);
    }
  } finally {
    if (!replaced) await rm(temporary, { force: true });
  }
}

/** Caller owns the writer lock. A failure after rename has an unknown durability outcome.
 * @experimental
 */
export async function replaceJournalFile(
  path: string,
  contents: string,
  beforeReplace?: () => void | Promise<void>,
): Promise<FileHandle> {
  return withFileAccess(path, "exclusive", async () => {
    await writeFileDurable(path, contents, beforeReplace === undefined ? {} : { beforeReplace });
    const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW;
    return open(path, constants.O_RDWR | constants.O_APPEND | noFollow, 0o600);
  });
}

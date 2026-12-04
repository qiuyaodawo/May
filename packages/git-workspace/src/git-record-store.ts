import { access, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  acquireFileLock,
  hasErrorCode,
  withFileAccess,
  writeFileDurable,
  type FileLock,
} from "@sortedyuan/may/storage";
import { exists } from "./git-repo.js";
import { GitWorkspaceConflictError, type CommitIntent } from "./git-workspace-types.js";

export class GitRecordStore {
  constructor(
    private readonly directory: () => string,
    private readonly defaultScope: () => string,
    private readonly readOnly: boolean,
  ) {}

  async acquireLock(scope = this.defaultScope()): Promise<{ close(): Promise<void> }> {
    if (this.readOnly) return { close: async () => {} };
    const directory = this.directory();
    await mkdir(directory, { recursive: true });
    const path = join(directory, `${scope}.lock`);
    let lock: FileLock;
    try {
      lock = await acquireFileLock(path);
    } catch (error) {
      if (hasErrorCode(error, "ELOCKED"))
        throw new GitWorkspaceConflictError("Git workspace is already in use by another process", { cause: error });
      throw error;
    }
    return { close: () => lock.release() };
  }

  async readRecords<T>(kind: string): Promise<T[]> {
    const directory = join(this.directory(), kind);
    if (!(await exists(directory))) return [];
    const values: T[] = [];
    for (const name of await readdir(directory)) {
      if (name.endsWith(".json")) {
        const path = join(directory, name);
        values.push(
          await withFileAccess(path, "shared", async () => JSON.parse(await readFile(path, "utf8")) as T, {
            initialize: !this.readOnly,
          }),
        );
      }
    }
    return values;
  }

  readRecord<T>(kind: string, id: string): Promise<T | undefined> {
    return readJson(join(this.directory(), kind, recordFilename(id)), !this.readOnly);
  }

  writeRecord(kind: string, id: string, value: unknown): Promise<void> {
    return writeJson(join(this.directory(), kind, recordFilename(id)), value);
  }

  readIntent(): Promise<CommitIntent | undefined> {
    return readJson(this.intentPath());
  }

  writeIntent(value: CommitIntent): Promise<void> {
    return writeJson(this.intentPath(), value);
  }

  removeIntent(): Promise<void> {
    return rm(this.intentPath());
  }

  private intentPath(): string {
    return join(this.directory(), `${this.defaultScope()}.intent.json`);
  }
}

function recordFilename(id: string): string {
  if (!/^[a-zA-Z0-9_-]+$/u.test(id)) throw new Error("Git record ID is invalid");
  return `${id}.json`;
}

async function readJson<T>(path: string, initialize = true): Promise<T | undefined> {
  try {
    if (!initialize) await access(path);
    return await withFileAccess(path, "shared", async () => JSON.parse(await readFile(path, "utf8")) as T, {
      initialize,
    });
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return undefined;
    throw error;
  }
}
async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(resolve(path, ".."), { recursive: true });
  await withFileAccess(path, "exclusive", () => writeFileDurable(path, `${JSON.stringify(value)}\n`));
}

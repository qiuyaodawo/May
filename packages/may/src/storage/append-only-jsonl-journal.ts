import { constants } from "node:fs";
import { lstat, open, type FileHandle } from "node:fs/promises";
import { AsyncStateSerializer } from "../core/index.js";
import { withFileAccess } from "./file-access.js";
import { acquireFileLock, replaceJournalFile, type FileLock } from "./file-ownership.js";

/** @experimental */
export interface JsonlJournalOptions<T> {
  readonly parse: (value: unknown) => T;
  readonly maxBytes: number;
  readonly writerLock?: string;
  readonly skipEmptyLines?: boolean;
}

/** @experimental */
export class AppendOnlyJsonlJournal<T> {
  private readonly operations = new AsyncStateSerializer();
  private closing: Promise<void> | undefined;
  private failed = false;

  private constructor(
    private readonly path: string,
    private readonly maxBytes: number,
    private readonly lock: FileLock | undefined,
    private size: number,
  ) {}

  static async inspect<T>(path: string, options: JsonlJournalOptions<T>): Promise<T[]> {
    await lstat(path);
    return withFileAccess(path, "shared", async () => {
      const file = await openRegular(path, constants.O_RDONLY);
      try {
        return (await readRecords(file, options)).records;
      } finally {
        await file.close();
      }
    });
  }

  static async open<T>(path: string, options: JsonlJournalOptions<T>) {
    const lock = options.writerLock === undefined ? undefined : await acquireFileLock(options.writerLock);
    try {
      return await withFileAccess(path, "exclusive", async () => {
        const file = await openRegular(path, constants.O_CREAT | constants.O_RDWR);
        try {
          const { records, committed, bytes } = await readRecords(file, options);
          if (committed !== bytes) {
            await file.truncate(committed);
            await file.sync();
          }
          return { records, journal: new AppendOnlyJsonlJournal<T>(path, options.maxBytes, lock, committed) };
        } finally {
          await file.close();
        }
      });
    } catch (error) {
      await lock?.release();
      throw error;
    }
  }

  append(record: T, compact?: () => Iterable<T>): Promise<void> {
    return this.operations.run(async () => {
      const line = encode(record);
      const bytes = Buffer.byteLength(line);
      if (this.size + bytes > this.maxBytes) {
        if (compact === undefined) throw new RangeError("JSONL journal exceeds its byte limit");
        await this.replaceRecords(compact());
        return;
      }
      await this.modify(async () => {
        await withFileAccess(this.path, "exclusive", async () => {
          const file = await openRegular(this.path, constants.O_RDWR | constants.O_APPEND);
          try {
            if ((await file.stat()).size !== this.size) throw new Error("JSONL journal changed while open");
            await file.writeFile(line);
            await file.sync();
          } finally {
            await file.close();
          }
        });
        this.size += bytes;
      });
    });
  }

  replace(records: Iterable<T>): Promise<void> {
    return this.operations.run(() => this.replaceRecords(records));
  }

  close(): Promise<void> {
    return (this.closing ??= this.operations.close().then(async () => this.lock?.release()));
  }

  private async replaceRecords(records: Iterable<T>): Promise<void> {
    const lines: string[] = [];
    let bytes = 0;
    for (const record of records) {
      const line = encode(record);
      bytes += Buffer.byteLength(line);
      if (bytes > this.maxBytes) throw new RangeError("JSONL checkpoint exceeds its byte limit");
      lines.push(line);
    }
    await this.modify(async () => {
      const file = await replaceJournalFile(this.path, lines.join(""), async () => {
        const info = await lstat(this.path);
        if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size !== this.size)
          throw new Error("JSONL journal changed while open");
      });
      await file.close();
      this.size = bytes;
    });
  }

  private async modify(write: () => Promise<void>): Promise<void> {
    if (this.failed) throw new Error("JSONL journal write outcome is unknown; close and reopen the journal");
    try {
      await this.lock?.assertHeld();
      await write();
    } catch (error) {
      this.failed = true;
      throw error;
    }
  }
}

function encode(value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("JSONL records must be JSON values");
  return `${json}\n`;
}

async function openRegular(path: string, flags: number): Promise<FileHandle> {
  const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW;
  const file = await open(path, flags | noFollow | constants.O_NONBLOCK, 0o600);
  try {
    const info = await file.stat({ bigint: true });
    const current = await lstat(path, { bigint: true });
    if (
      !current.isFile() ||
      current.isSymbolicLink() ||
      info.nlink !== 1n ||
      info.dev !== current.dev ||
      info.ino !== current.ino
    )
      throw new Error(`JSONL journal must be an unchanged regular file: ${path}`);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function readRecords<T>(file: FileHandle, options: JsonlJournalOptions<T>) {
  if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0)
    throw new RangeError("JSONL byte limit must be a positive safe integer");
  const size = (await file.stat()).size;
  if (size > options.maxBytes) throw new RangeError("JSONL journal exceeds its byte limit");
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
    if (bytesRead === 0) throw new Error("JSONL journal changed during read");
    offset += bytesRead;
  }
  if ((await file.stat()).size !== size) throw new Error("JSONL journal changed during read");
  const committed = bytes.lastIndexOf(10) + 1;
  const records: T[] = [];
  for (const line of bytes.subarray(0, committed).toString("utf8").split("\n").slice(0, -1)) {
    if (line !== "" || !options.skipEmptyLines) records.push(options.parse(JSON.parse(line)));
  }
  return { records, committed, bytes: size };
}

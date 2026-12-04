import { AppendOnlyJsonlJournal } from "@sortedyuan/may/storage";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { AsyncStateSerializer } from "@sortedyuan/may/core";

interface Revision {
  readonly format: 1;
  readonly revision: number;
}

type RecordOf<T> = T | { checkpoint: T };

function replay<T extends Revision>(validate: (value: T) => void, initial?: T) {
  let current = initial;
  return {
    parse(value: unknown): RecordOf<T> {
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Invalid resource journal record");
      const record = value as RecordOf<T>;
      const checkpoint = "checkpoint" in record;
      const next = checkpoint ? record.checkpoint : record;
      validate(next);
      if (!(current === initial && checkpoint) && next.revision !== (current?.revision ?? 0) + 1)
        throw new Error("Invalid resource journal sequence");
      current = next;
      return record;
    },
    get current() {
      return current;
    },
  };
}

/** Internal, exclusive-writer snapshot journal. No recovery operation replays effects. */
export class ResourceJournal<T extends Revision> {
  private readonly serial = new AsyncStateSerializer();
  private failed = false;
  private closing: Promise<void> | undefined;
  private constructor(
    private readonly journal: AppendOnlyJsonlJournal<RecordOf<T>>,
    private current: T,
    private readonly validate: (value: T) => void,
  ) {}

  /** 查询保持日志内容不变；首次访问会创建协调文件，读取时持有共享访问锁。 */
  static async inspect<T extends Revision>(
    path: string,
    validate: (value: T) => void,
    maxBytes = 67_108_864,
  ): Promise<T | undefined> {
    const state = replay(validate);
    await AppendOnlyJsonlJournal.inspect(path, { parse: state.parse, maxBytes });
    return state.current;
  }

  static async open<T extends Revision>(
    path: string,
    initial: T,
    validate: (value: T) => void,
    maxBytes = 67_108_864,
  ): Promise<ResourceJournal<T>> {
    await mkdir(dirname(path), { recursive: true });
    validate(initial);
    const state = replay(validate, initial);
    const opened = await AppendOnlyJsonlJournal.open(path, {
      parse: state.parse,
      maxBytes,
      writerLock: `${path}.lock`,
    });
    const journal = new ResourceJournal(opened.journal, state.current ?? initial, validate);
    try {
      if (opened.records.length === 0) await journal.transact((current) => ({ ...current }));
      return journal;
    } catch (error) {
      await journal.close();
      throw error;
    }
  }

  snapshot(): Promise<T> {
    return this.serial.run(() => {
      this.check();
      return structuredClone(this.current);
    });
  }

  transact(update: (state: T) => T | undefined | Promise<T | undefined>): Promise<T> {
    return this.serial.run(async () => {
      this.check();
      const updated = await update(structuredClone(this.current));
      if (updated === undefined) return structuredClone(this.current);
      const next = { ...updated, revision: this.current.revision + 1 };
      this.validate(next);
      try {
        await this.journal.append(next, () => [{ checkpoint: next }]);
      } catch (error) {
        if (error instanceof RangeError) throw new Error("Resource snapshot exceeds its byte limit", { cause: error });
        this.failed = true;
        throw error;
      }
      this.current = next;
      return structuredClone(next);
    });
  }

  close(): Promise<void> {
    return (this.closing ??= this.serial.close().then(() => this.journal.close()));
  }

  private check(): void {
    if (this.failed) throw new Error("Resource write outcome unknown; close and inspect before continuing");
  }
}

export function resourceId(value: string, label: string): void {
  if (typeof value !== "string" || value.length < 1 || value.length > 256 || /[\u0000-\u001f]/u.test(value))
    throw new TypeError(`Invalid ${label}`);
}

export function count(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${label} must be a positive safe integer`);
}

export function amount(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`${label} must be finite and non-negative`);
}

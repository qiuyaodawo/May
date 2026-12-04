import { AppendOnlyJsonlJournal, hasErrorCode } from "@sortedyuan/may/storage";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { AsyncStateSerializer } from "@sortedyuan/may/core";
import type { CoordinationJournal, CoordinationSnapshot, CoordinationStore } from "./types.js";
import { validateSnapshot } from "./snapshot-validation.js";
import { copy, name, positive } from "./validation.js";

type CoordinationRecord = CoordinationSnapshot | { checkpoint: CoordinationSnapshot };

function replay(id: string) {
  let current: CoordinationSnapshot | undefined;
  return {
    parse(value: unknown): CoordinationRecord {
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Invalid coordination journal record");
      const record = value as CoordinationRecord;
      const checkpoint = "checkpoint" in record;
      const next = checkpoint ? record.checkpoint : record;
      validateSnapshot(next, id);
      if (!(current === undefined && checkpoint) && next.revision !== (current?.revision ?? 0) + 1)
        throw new Error("Invalid coordination journal sequence");
      current = next;
      return record;
    },
    get current() {
      return current;
    },
  };
}

/** Local single-writer JSONL journal.
 * @experimental
 */
export class FileCoordinationStore implements CoordinationStore {
  readonly directory: string;
  constructor(
    directory: string,
    readonly maxJournalBytes = 67_108_864,
  ) {
    this.directory = resolve(directory);
    positive(maxJournalBytes, "maxJournalBytes");
  }

  /** 查询保持日志内容不变；首次访问会创建协调文件，读取时持有共享访问锁。 */
  async inspect(id: string): Promise<CoordinationSnapshot | undefined> {
    name(id, "coordination id");
    const path = join(this.directory, `${Buffer.from(id).toString("base64url")}.jsonl`);
    const state = replay(id);
    try {
      await AppendOnlyJsonlJournal.inspect(path, { parse: state.parse, maxBytes: this.maxJournalBytes });
      return state.current === undefined ? undefined : copy(state.current);
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) return undefined;
      throw error;
    }
  }

  async acquire(id: string): Promise<CoordinationJournal> {
    name(id, "coordination id");
    await mkdir(this.directory, { recursive: true });
    const filename = Buffer.from(id).toString("base64url");
    const state = replay(id);
    const { journal } = await AppendOnlyJsonlJournal.open(join(this.directory, `${filename}.jsonl`), {
      parse: state.parse,
      maxBytes: this.maxJournalBytes,
      writerLock: join(this.directory, `${filename}.lock`),
    });
    return coordinationJournal(journal, id, state.current);
  }
}

function coordinationJournal(
  journal: AppendOnlyJsonlJournal<CoordinationRecord>,
  id: string,
  initial: CoordinationSnapshot | undefined,
): CoordinationJournal {
  const serial = new AsyncStateSerializer();
  let current = initial;
  let failed = false;
  let closing: Promise<void> | undefined;
  return {
    read: () =>
      serial.run(() => {
        if (failed) throw new Error("Journal write outcome is unknown; reopen before continuing");
        return current === undefined ? undefined : copy(current);
      }),
    commit: (snapshot, expectedRevision) => {
      const next = copy(snapshot);
      return serial.run(async () => {
        if (failed) throw new Error("Journal write outcome is unknown; reopen before continuing");
        validateSnapshot(next, id);
        if ((current?.revision ?? 0) !== expectedRevision || next.revision !== expectedRevision + 1)
          throw new Error("Coordination revision conflict");
        try {
          await journal.append(next, () => [{ checkpoint: next }]);
        } catch (error) {
          if (error instanceof RangeError)
            throw new Error("Coordination snapshot exceeds maxJournalBytes", { cause: error });
          failed = true;
          throw error;
        }
        current = next;
      });
    },
    close: () => (closing ??= serial.close().then(() => journal.close())),
  };
}

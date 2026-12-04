import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { acquireFileLockSync, hasErrorCode, type FileLockSync } from "@sortedyuan/may/storage";

const SCHEMA_VERSION = 1;
const APPLICATION_ID = 0x4d434c57;

export class GatewayStore {
  readonly directory: string;
  readonly path: string;
  private closed = false;
  private transactionDepth = 0;
  private savepointSequence = 0;

  private constructor(
    directory: string,
    private readonly database: DatabaseSync,
    private readonly lock: FileLockSync,
  ) {
    this.directory = directory;
    this.path = join(directory, "gateway.sqlite");
  }

  static open(directory: string): GatewayStore {
    const resolved = resolve(directory);
    mkdirSync(resolved, { recursive: true, mode: 0o700 });
    let lock: FileLockSync;
    try {
      lock = acquireFileLockSync(join(resolved, "host.lock"));
    } catch (error) {
      if (hasErrorCode(error, "ELOCKED"))
        throw new Error(`Gateway data directory is already in use: ${resolved}`, { cause: error });
      throw error;
    }
    let database: DatabaseSync | undefined;
    try {
      const path = join(resolved, "gateway.sqlite");
      if (!existsSync(path)) closeSync(openSync(path, "wx", 0o600));
      const connection = new DatabaseSync(path);
      database = connection;
      connection.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL;");
      const identity = connection.prepare("PRAGMA application_id").get();
      const schema = connection.prepare("PRAGMA user_version").get();
      if (!identity || !schema) throw new Error("Unable to read Gateway database metadata");
      const applicationId = Number(identity.application_id);
      const version = Number(schema.user_version);
      if (applicationId !== 0 && applicationId !== APPLICATION_ID)
        throw new Error("Database belongs to another application");
      if (version > SCHEMA_VERSION) throw new Error("Gateway database requires a newer MaybeClaw version");
      if (version !== 0 && applicationId !== APPLICATION_ID) throw new Error("Invalid Gateway database identity");
      connection.exec("PRAGMA journal_mode = WAL;");
      const store = new GatewayStore(resolved, connection, lock);
      if (version === 0)
        store.transaction(() => {
          connection.exec(`CREATE TABLE records (
          collection TEXT NOT NULL,
          record_id TEXT NOT NULL,
          payload TEXT NOT NULL CHECK(json_valid(payload)),
          PRIMARY KEY(collection, record_id)
        ) STRICT;
        PRAGMA application_id = ${APPLICATION_ID};
        PRAGMA user_version = ${SCHEMA_VERSION};`);
        });
      database.prepare("SELECT collection, record_id, payload FROM records LIMIT 0").all();
      return store;
    } catch (error) {
      try {
        database?.close();
      } finally {
        lock.release();
      }
      throw error;
    }
  }

  get<T>(collection: string, id: string): T | undefined {
    this.assertOpen();
    validateCollection(collection);
    validateKey(id);
    const row = this.database
      .prepare("SELECT payload FROM records WHERE collection = ? AND record_id = ?")
      .get(collection, id);
    return row === undefined ? undefined : (JSON.parse(String(row.payload)) as T);
  }

  list<T>(collection: string): T[] {
    this.assertOpen();
    validateCollection(collection);
    return this.database
      .prepare("SELECT payload FROM records WHERE collection = ? ORDER BY rowid")
      .all(collection)
      .map((row) => JSON.parse(String(row.payload)) as T);
  }

  entries<T>(collection: string): { id: string; value: T }[] {
    this.assertOpen();
    validateCollection(collection);
    return this.database
      .prepare("SELECT record_id, payload FROM records WHERE collection = ? ORDER BY rowid")
      .all(collection)
      .map((row) => ({ id: String(row.record_id), value: JSON.parse(String(row.payload)) as T }));
  }

  put(collection: string, id: string, value: unknown): void {
    this.assertOpen();
    validateCollection(collection);
    validateKey(id);
    const payload = JSON.stringify(value);
    if (payload === undefined) throw new Error("Gateway records require JSON values");
    this.database
      .prepare(
        "INSERT INTO records(collection, record_id, payload) VALUES (?, ?, ?) ON CONFLICT(collection, record_id) DO UPDATE SET payload = excluded.payload",
      )
      .run(collection, id, payload);
  }

  delete(collection: string, id: string): void {
    this.assertOpen();
    validateCollection(collection);
    validateKey(id);
    this.database.prepare("DELETE FROM records WHERE collection = ? AND record_id = ?").run(collection, id);
  }

  transaction<T>(fn: () => T): T {
    this.assertOpen();
    if (fn.constructor.name === "AsyncFunction") throw new Error("Gateway transactions require a synchronous callback");
    const outer = this.transactionDepth === 0;
    const savepoint = `gateway_${++this.savepointSequence}`;
    this.database.exec(outer ? "BEGIN IMMEDIATE" : `SAVEPOINT ${savepoint}`);
    this.transactionDepth++;
    try {
      const result = fn();
      if (result !== null && (typeof result === "object" || typeof result === "function") && "then" in result) {
        throw new Error("Gateway transactions cannot return a Promise");
      }
      this.database.exec(outer ? "COMMIT" : `RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      this.database.exec(outer ? "ROLLBACK" : `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`);
      throw error;
    } finally {
      this.transactionDepth--;
    }
  }

  close(): void {
    if (this.closed) return;
    if (this.transactionDepth !== 0) throw new Error("Cannot close a Gateway store inside a transaction");
    this.database.close();
    this.closed = true;
    this.lock.release();
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("Gateway store is closed");
  }
}

function validateCollection(collection: string): void {
  if (typeof collection !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(collection))
    throw new Error("Invalid Gateway collection name");
}

function validateKey(id: string): void {
  if (typeof id !== "string" || id.length === 0 || id.length > 512 || /[\u0000-\u001f\u007f]/u.test(id))
    throw new Error("Invalid Gateway record ID");
}

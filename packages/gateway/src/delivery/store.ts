import { replaceJournalFile, withFileAccess } from "@sortedyuan/may/storage";
import { access, open, readFile, type FileHandle } from "node:fs/promises";
import { digest, validateId } from "./identity.js";

/** @experimental */
export interface ChannelInput {
  account: string;
  eventId: string;
  sender: string;
  conversation: string;
  text: string;
  kind?: "private" | "group";
  threadId?: string;
  messageId?: string;
  replyTo?: string;
  replyToBot?: boolean;
  mentioned?: boolean;
  eventType?: "message" | "edit" | "delete" | "member-left" | "member-joined";
  occurredAt?: string;
  attachments?: ChannelAttachment[];
}
/** @experimental */
export interface ChannelAttachment {
  id: string;
  kind: "image" | "file" | "audio" | "video" | "unsupported";
  name?: string;
  mediaType?: string;
  size?: number;
  source: ChannelAttachmentSource;
}
/** @experimental */
export interface ChannelAttachmentSource {
  platform: string;
  [key: string]: string;
}
/** @experimental */
export interface ChannelDeliveryReceipt {
  messageId: string;
  threadId?: string;
}
/** @experimental */
export interface InboxRecord {
  kind: "inbox";
  id: string;
  input: ChannelInput;
  processed: boolean;
  taskId?: string;
  terminalNotified?: boolean;
}
/** @experimental */
export interface DeliveryRecord {
  imageId?: string;
  after?: string;
  kind: "delivery";
  id: string;
  account: string;
  sender: string;
  conversation: string;
  text: string;
  taskId?: string;
  status: "pending" | "sending" | "sent" | "unknown" | "suppressed";
  threadId?: string;
  replyTo?: string;
  messageId?: string;
  conversationKind?: "private" | "group";
}
interface CursorRecord {
  kind: "cursor";
  id: string;
  offset: number;
}
/** @experimental */
export type ChannelRecord = InboxRecord | DeliveryRecord | CursorRecord;

/** @experimental */
export class ChannelStore {
  private records = new Map<string, ChannelRecord>();
  private tail: Promise<void> = Promise.resolve();
  private size = 0;
  private closing: Promise<void> | undefined;
  private constructor(
    private file: FileHandle | undefined,
    private readonly path: string,
  ) {}
  static async inspect(path: string): Promise<ChannelRecord[]> {
    await access(path);
    const bytes = await withFileAccess(path, "shared", () => readFile(path));
    if (bytes.length > 32 * 1024 * 1024) throw new Error("Channel journal exceeds size limit");
    const records = new Map<string, ChannelRecord>();
    const end = bytes.lastIndexOf(10) + 1;
    for (const line of bytes.subarray(0, end).toString("utf8").split("\n").filter(Boolean)) {
      const record = JSON.parse(line) as ChannelRecord;
      validateRecord(record);
      records.set(record.id, record);
    }
    return [...records.values()];
  }
  static async open(path: string): Promise<ChannelStore> {
    let file: FileHandle | undefined;
    try {
      const store = await withFileAccess(path, "exclusive", async () => {
        file = await open(path, "a+", 0o600);
        const opened = new ChannelStore(file, path);
        if ((await file.stat()).size > 32 * 1024 * 1024) throw new Error("Channel journal exceeds size limit");
        const bytes = await file.readFile();
        if (bytes.length > 32 * 1024 * 1024)
          throw new Error("Channel journal is full; archive stopped host data before continuing");
        const end = bytes.lastIndexOf(10) + 1;
        for (const line of bytes.subarray(0, end).toString("utf8").split("\n").filter(Boolean)) {
          const record = JSON.parse(line) as ChannelRecord;
          validateRecord(record);
          opened.records.set(record.id, record);
        }
        if (end !== bytes.length) {
          const repair = await open(path, "r+");
          try {
            await repair.truncate(end);
            await repair.sync();
          } finally {
            await repair.close();
          }
        }
        opened.size = end;
        return opened;
      });
      for (const record of store.values())
        if (record.kind === "delivery" && record.status === "sending")
          await store.put({ ...record, status: "unknown" });
      return store;
    } catch (error) {
      await file?.close();
      throw error;
    }
  }
  get(id: string): ChannelRecord | undefined {
    const value = this.records.get(id);
    return value && structuredClone(value);
  }
  values(): ChannelRecord[] {
    return [...this.records.values()].map((value) => structuredClone(value));
  }
  put(record: ChannelRecord): Promise<void> {
    if (this.closing) return Promise.reject(new Error("Channel store is closed"));
    const copy = structuredClone(record);
    try {
      validateRecord(copy);
    } catch (error) {
      return Promise.reject(error);
    }
    const operation = this.tail.then(async () => {
      const line = JSON.stringify(copy) + "\n",
        length = Buffer.byteLength(line);
      if (this.size + length > 32 * 1024 * 1024) {
        const records = new Map(this.records);
        records.set(copy.id, copy);
        const checkpoint = [...records.values()].map((value) => JSON.stringify(value) + "\n").join("");
        if (Buffer.byteLength(checkpoint) > 32 * 1024 * 1024)
          throw new Error("Channel state limit reached; archive stopped host data");
        await this.replaceJournal(checkpoint);
      } else {
        await withFileAccess(this.path, "exclusive", async () => {
          const file = await this.ensureFile();
          await file.writeFile(line);
          await file.sync();
        });
        this.size += length;
      }
      this.records.set(copy.id, copy);
    });
    this.tail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }
  remove(ids: readonly string[]): Promise<void> {
    if (this.closing) return Promise.reject(new Error("Channel store is closed"));
    for (const id of ids) validateId(id);
    const operation = this.tail.then(async () => {
      const remaining = new Map(this.records);
      for (const id of ids) remaining.delete(id);
      if (remaining.size === this.records.size) return;
      const checkpoint = [...remaining.values()].map((record) => JSON.stringify(record) + "\n").join("");
      await this.replaceJournal(checkpoint);
      this.records = remaining;
    });
    this.tail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }
  close(): Promise<void> {
    return (this.closing ??= (async () => {
      try {
        await this.tail;
      } finally {
        const handle = this.file;
        this.file = undefined;
        if (handle !== undefined) await handle.close();
      }
    })());
  }
  private async ensureFile(): Promise<FileHandle> {
    if (this.file === undefined) {
      this.file = await open(this.path, "a+", 0o600);
    }
    return this.file;
  }
  private async replaceJournal(checkpoint: string): Promise<void> {
    const handle = this.file;
    this.file = undefined;
    if (handle !== undefined) await handle.close();
    this.file = await replaceJournalFile(this.path, checkpoint);
    this.size = Buffer.byteLength(checkpoint);
  }
}
/** @experimental */
export function inboxId(input: ChannelInput): string {
  return digest({ account: input.account, eventId: input.eventId });
}
/** @experimental */
export function cursorId(account: string): string {
  return digest({ account, type: "cursor" });
}
function validateRecord(value: ChannelRecord): void {
  if (!value || typeof value !== "object") throw new Error("Invalid channel record");
  validateId(value.id);
  if (value.kind === "cursor") {
    if (!Number.isSafeInteger(value.offset) || value.offset < 0) throw new Error("Invalid channel cursor");
  } else if (value.kind === "inbox") {
    const input = value.input;
    if (!input || inboxId(input) !== value.id || typeof value.processed !== "boolean")
      throw new Error("Invalid inbox record");
    validateChannelInput(input);
    if (value.taskId) validateId(value.taskId);
  } else if (value.kind === "delivery") {
    if (value.imageId) {
      validateId(value.imageId);
      if (!value.taskId) throw new Error("Image delivery requires a task");
    }
    if (value.after) validateId(value.after);
    for (const key of ["account", "sender", "conversation", "text"] as const)
      if (typeof value[key] !== "string" || !value[key] || value[key].length > (key === "text" ? 4096 : 256))
        throw new Error("Invalid channel delivery");
    if (!["pending", "sending", "sent", "unknown", "suppressed"].includes(value.status))
      throw new Error("Invalid delivery status");
    for (const key of ["threadId", "replyTo", "messageId"] as const) optionalString(value[key], key);
    if (value.conversationKind !== undefined && !["private", "group"].includes(value.conversationKind))
      throw new Error("Invalid delivery conversation kind");
    if (value.taskId) validateId(value.taskId);
  } else throw new Error("Unknown channel record");
}
/** @experimental */
export function validateChannelInput(input: ChannelInput): void {
  for (const key of ["account", "eventId", "sender", "conversation"] as const) {
    if (typeof input[key] !== "string" || !input[key] || input[key].length > 256)
      throw new Error("Invalid channel input");
  }
  const membership = input.eventType === "member-left" || input.eventType === "member-joined";
  if (
    typeof input.text !== "string" ||
    input.text.length > 16_384 ||
    (!input.text.trim() && input.eventType !== "delete" && !membership && !input.attachments?.length)
  )
    throw new Error("Invalid channel input text");
  if (input.kind !== undefined && !["private", "group"].includes(input.kind))
    throw new Error("Invalid channel conversation kind");
  if (
    input.eventType !== undefined &&
    !["message", "edit", "delete", "member-left", "member-joined"].includes(input.eventType)
  )
    throw new Error("Invalid channel event type");
  for (const key of ["threadId", "messageId", "replyTo", "occurredAt"] as const) optionalString(input[key], key);
  for (const key of ["replyToBot", "mentioned"] as const)
    if (input[key] !== undefined && typeof input[key] !== "boolean") throw new Error(`Invalid ${key}`);
  if ((input.eventType === "edit" || input.eventType === "delete") && !input.messageId)
    throw new Error("Message changes require a message ID");
  if (membership && (input.kind !== "group" || input.threadId || input.attachments?.length))
    throw new Error("Member changes require a group entrance without attachments");
  if (input.attachments !== undefined) {
    if (!Array.isArray(input.attachments) || input.attachments.length > 20)
      throw new Error("Invalid channel attachments");
    for (const attachment of input.attachments) {
      if (!attachment || !["image", "file", "audio", "video", "unsupported"].includes(attachment.kind))
        throw new Error("Invalid channel attachment");
      if (typeof attachment.id !== "string" || !attachment.id || attachment.id.length > 256)
        throw new Error("Invalid attachment ID");
      optionalString(attachment.name, "attachment name", 1024);
      optionalString(attachment.mediaType, "attachment media type");
      if (attachment.size !== undefined && (!Number.isSafeInteger(attachment.size) || attachment.size < 0))
        throw new Error("Invalid attachment size");
      if (
        !attachment.source ||
        typeof attachment.source !== "object" ||
        Array.isArray(attachment.source) ||
        typeof attachment.source.platform !== "string" ||
        !attachment.source.platform.trim() ||
        attachment.source.platform.length > 128
      )
        throw new Error("Invalid attachment source");
      const references = Object.entries(attachment.source);
      if (
        references.length > 32 ||
        references.some(
          ([key, value]) => !key || key.length > 128 || typeof value !== "string" || !value || value.length > 4096,
        )
      )
        throw new Error("Invalid attachment source reference");
    }
  }
}
function optionalString(value: unknown, label: string, limit = 256): void {
  if (value !== undefined && (typeof value !== "string" || !value || value.length > limit))
    throw new Error(`Invalid ${label}`);
}

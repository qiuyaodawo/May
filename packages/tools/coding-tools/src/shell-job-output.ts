import { StringDecoder } from "node:string_decoder";
import { runBoundedCommand } from "./process-termination.js";

// Keep the newest unread bytes, even for a process that never closes stdout.
export class JobOutput {
  private readonly data: Buffer;
  private next = 0;
  private unread = 0;
  private decoder = new StringDecoder("utf8");
  total = 0;

  constructor(maximum: number) {
    this.data = Buffer.alloc(maximum);
  }

  append(chunk: Buffer): void {
    const size = this.data.length;
    this.total += chunk.length;
    this.unread += chunk.length;
    if (chunk.length >= size) {
      chunk.copy(this.data, 0, chunk.length - size);
      this.next = 0;
      return;
    }
    const copied = chunk.copy(this.data, this.next);
    if (copied < chunk.length) chunk.copy(this.data, 0, copied);
    this.next = (this.next + chunk.length) % size;
  }

  take(done: boolean) {
    const size = this.data.length;
    const truncated = this.unread > size;
    const bytes = Math.min(this.unread, size);
    const start = (this.next + size - bytes) % size;
    const chunk =
      start + bytes <= size
        ? this.data.subarray(start, start + bytes)
        : Buffer.concat([this.data.subarray(start), this.data.subarray(0, this.next)]);
    let offset = 0;
    if (truncated) {
      this.decoder = new StringDecoder("utf8");
      while (offset < chunk.length && (chunk.readUInt8(offset) & 0xc0) === 0x80) offset++;
    }
    this.unread = 0;
    const text = this.decoder.write(chunk.subarray(offset)) + (done ? this.decoder.end() : "");
    return { text, truncated };
  }
}

// The Docker CLI is not the workload. Only sample live, detached Linux host sessions.
export async function sampleJobResources(pid: number | undefined) {
  if (pid === undefined || process.platform !== "linux") return {};
  try {
    const output = await runBoundedCommand("/bin/ps", ["--sid", String(pid), "-o", "rss=,times="], 1500);
    let residentBytes = 0;
    let cpuSeconds = 0;
    for (const line of output.trim().split("\n")) {
      const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line);
      if (!match) return {};
      residentBytes += Number(match[1]) * 1024;
      cpuSeconds += Number(match[2]);
    }
    return { residentBytes, cpuSeconds };
  } catch {
    return {};
  }
}

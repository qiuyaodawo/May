import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { hasErrorCode } from "@sortedyuan/may/storage";

type Channel = "stdout" | "stderr";
const channels = ["stdout", "stderr"] as const;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

class HeadTail {
  private undecided = "";
  private droppingCluster = false;
  private readonly head: string[] = [];
  private headBytes = 0;
  private headDone = false;
  private tail: { text: string; bytes: number }[] = [];
  private tailBytes = 0;
  private tailStart = 0;
  private readonly separator: string;
  private readonly headLimit: number;
  private readonly tailLimit: number;

  constructor(private readonly maximum: number) {
    this.separator = maximum >= 7 ? "\n…\n" : "";
    const remaining = maximum - Buffer.byteLength(this.separator);
    this.headLimit = Math.ceil(remaining / 2);
    this.tailLimit = remaining - this.headLimit;
  }

  append(text: string): void {
    if (text === "") return;
    let last: string | undefined;
    for (const { segment } of segmenter.segment(this.undecided + text)) {
      if (last !== undefined) {
        if (this.droppingCluster) this.droppingCluster = false;
        else this.keep(last);
      }
      last = segment;
    }
    this.undecided = last ?? "";
    if (Buffer.byteLength(this.undecided) > Math.max(this.maximum, 65_536)) {
      this.keepOversized();
      this.droppingCluster = true;
      this.undecided = [...this.undecided].at(-1) ?? "";
    }
  }

  finish(): string {
    if (!this.droppingCluster && this.undecided !== "") this.keep(this.undecided);
    return `${this.head.join("")}${this.separator}${this.tail
      .slice(this.tailStart)
      .map(({ text }) => text)
      .join("")}`;
  }

  private keepOversized(): void {
    this.headDone = true;
    this.tail = [];
    this.tailBytes = 0;
    this.tailStart = 0;
  }

  private keep(text: string): void {
    const bytes = Buffer.byteLength(text);
    if (!this.headDone) {
      if (this.headBytes + bytes <= this.headLimit) {
        this.head.push(text);
        this.headBytes += bytes;
        return;
      }
      this.headDone = true;
    }
    if (bytes > this.tailLimit) {
      this.keepOversized();
      return;
    }
    this.tail.push({ text, bytes });
    this.tailBytes += bytes;
    while (this.tailBytes > this.tailLimit) {
      this.tailBytes -= this.tail[this.tailStart]?.bytes ?? 0;
      this.tailStart++;
    }
    if (this.tailStart > 4096 && this.tailStart * 2 >= this.tail.length) {
      this.tail = this.tail.slice(this.tailStart);
      this.tailStart = 0;
    }
  }
}

class Preview {
  private readonly decoder = new StringDecoder("utf8");
  private readonly original: string[] = [];
  private bytes = 0;
  private shortened?: HeadTail;

  constructor(private readonly maximum: number) {}

  append(raw: Buffer): void {
    this.appendText(this.decoder.write(raw));
  }

  private appendText(text: string): void {
    if (this.shortened !== undefined) {
      this.shortened.append(text);
      return;
    }
    this.bytes += Buffer.byteLength(text);
    if (this.bytes <= this.maximum) {
      if (text !== "") this.original.push(text);
      return;
    }
    const preview = new HeadTail(this.maximum);
    this.shortened = preview;
    for (const previous of this.original) preview.append(previous);
    this.original.length = 0;
    preview.append(text);
  }

  finish(): { text: string; truncated: boolean } {
    this.appendText(this.decoder.end());
    return this.shortened === undefined
      ? { text: this.original.join(""), truncated: false }
      : { text: this.shortened.finish(), truncated: true };
  }
}

export class ShellOutputCapture {
  private readonly streams: Record<Channel, Preview>;
  private readonly buffered: Record<Channel, Buffer[]> = { stdout: [], stderr: [] };
  private readonly files = new Map<Channel, number>();
  private bufferedBytes = 0;
  private staging: string | undefined;

  constructor(
    private readonly workspace: string,
    private readonly directory: string | undefined,
    private readonly maximum: number,
  ) {
    this.streams = { stdout: new Preview(maximum), stderr: new Preview(maximum) };
  }

  append(channel: Channel, raw: Buffer): void {
    this.streams[channel].append(raw);
    if (
      this.staging === undefined &&
      (this.directory !== undefined || this.bufferedBytes + raw.length > this.maximum * 2)
    ) {
      this.stage();
    }
    if (this.staging === undefined) {
      this.buffered[channel].push(raw);
      this.bufferedBytes += raw.length;
    } else this.write(channel, raw);
  }

  finish(minimize: (channel: Channel, text: string) => string) {
    const stdout = this.streams.stdout.finish();
    const stderr = this.streams.stderr.finish();
    const stdoutText = minimize("stdout", stdout.text);
    const stderrText = minimize("stderr", stderr.text);
    if (
      stdout.truncated ||
      stderr.truncated ||
      stdoutText !== stdout.text ||
      stderrText !== stderr.text ||
      this.directory !== undefined
    ) {
      this.stage();
    }
    const staging = this.staging;
    let outputPath: string | undefined;
    if (staging !== undefined) {
      this.closeFiles();
      outputPath = join(staging, "..", `command-${randomUUID()}`);
      renameSync(staging, outputPath);
      this.staging = undefined;
    }
    return {
      stdout: stdoutText,
      stderr: stderrText,
      stdoutTruncated: stdout.truncated,
      stderrTruncated: stderr.truncated,
      ...(outputPath === undefined ? {} : { outputPath }),
    };
  }

  discard(): void {
    this.closeFiles();
    if (this.staging !== undefined) rmSync(this.staging, { recursive: true, force: true });
    this.staging = undefined;
  }

  private stage(): void {
    if (this.staging !== undefined) return;
    const defaultRoot = join(this.workspace, ".test-output");
    const output = this.directory ?? join(defaultRoot, "shell-output");
    if (this.directory === undefined) ensureDirectory(defaultRoot);
    ensureDirectory(output, this.directory !== undefined);
    this.staging = mkdtempSync(join(output, ".capture-"));
    for (const channel of channels) {
      this.files.set(channel, openSync(join(this.staging, channel), "wx", 0o600));
      for (const raw of this.buffered[channel]) this.write(channel, raw);
      this.buffered[channel].length = 0;
    }
  }

  private write(channel: Channel, raw: Buffer): void {
    const file = this.files.get(channel);
    if (file === undefined) throw new Error(`Missing ${channel} capture file`);
    for (let offset = 0; offset < raw.length;) {
      offset += writeSync(file, raw, offset, raw.length - offset);
    }
  }

  private closeFiles(): void {
    for (const [channel, file] of this.files) {
      this.files.delete(channel);
      closeSync(file);
    }
  }
}

function ensureDirectory(path: string, recursive = false): void {
  try {
    mkdirSync(path, { recursive, mode: 0o700 });
  } catch (error) {
    if (!hasErrorCode(error, "EEXIST")) throw error;
  }
  const info = lstatSync(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Unsafe shell output directory: ${path}`);
}

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { CodingToolError } from "./errors.js";

export async function readWindow(
  file: string | Buffer,
  displayPath: string,
  offset: number,
  limit: number,
  maxBytes: number,
  numbered: boolean,
  signal: AbortSignal,
) {
  const stream = typeof file === "string" ? createReadStream(file, { signal }) : [file];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const hash = createHash("sha256");
  const chunks: string[] = [];
  let bytes = 0;
  let line = 1;
  let lastLine = 0;
  let received = false;
  let truncated = false;
  let started = false;
  let ending = "";

  function append(text: string): boolean {
    if (truncated) return false;
    const size = Buffer.byteLength(text);
    if (bytes + size > maxBytes) {
      truncated = true;
      return false;
    }
    chunks.push(text);
    bytes += size;
    return true;
  }

  function startLine() {
    if (started || line < offset || line >= offset + limit || truncated) return;
    if (lastLine !== 0 && !append(ending)) return;
    if (numbered && !append(`${line}: `)) return;
    started = true;
    lastLine = line;
  }

  function consume(text: string, final: boolean) {
    for (const match of text.matchAll(/\r\n|\r|\n|[^\r\n]+/gu)) {
      const part = match[0];
      received = true;
      startLine();
      if (part === "\r" || part === "\n" || part === "\r\n") {
        ending = part;
        line++;
        started = false;
      } else if (started && !truncated && bytes + Buffer.byteLength(part) <= maxBytes) {
        append(part);
      } else if (started && !truncated) {
        for (const character of part) {
          if (!append(character)) break;
        }
      }
    }
    if (final && received) startLine();
  }

  function decode(chunk?: Buffer): string {
    try {
      return decoder.decode(chunk, { stream: chunk !== undefined });
    } catch (error) {
      throw new CodingToolError("CODING_TOOL_NOT_TEXT", `File is not valid UTF-8 text: ${displayPath}`, {
        cause: error,
      });
    }
  }

  let pending = "";
  for await (const chunk of stream) {
    signal.throwIfAborted();
    if (!Buffer.isBuffer(chunk)) throw new TypeError("Expected file bytes");
    hash.update(chunk);
    const text = pending + decode(chunk);
    pending = text.endsWith("\r") ? "\r" : "";
    consume(pending === "" ? text : text.slice(0, -1), false);
  }
  consume(pending + decode(), true);
  const totalLines = received ? line : 0;
  if (offset > Math.max(totalLines, 1)) {
    throw new CodingToolError(
      "CODING_TOOL_READ_RANGE",
      `read: offset ${offset} exceeds ${totalLines} lines in ${displayPath}`,
    );
  }
  const digest = hash.digest("hex");
  return {
    content: chunks.join(""),
    startLine: lastLine === 0 ? 0 : offset,
    endLine: lastLine,
    totalLines,
    truncated: truncated || offset > 1 || lastLine < totalLines,
    digest,
  };
}

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

export async function setRenameWriteBreakpoint(command, secondFile) {
  const storage = new URL("./file-ownership.js", import.meta.resolve("@sortedyuan/may/storage"));
  const source = await readFile(storage, "utf8");
  const lineNumber = source.split(/\r?\n/u).findIndex((line) => line.includes("options.signal?.throwIfAborted()"));
  assert.ok(lineNumber >= 0);
  const breakpoint = await command("Debugger.setBreakpointByUrl", {
    url: storage.href,
    lineNumber,
    condition: `path.endsWith(${JSON.stringify(secondFile)})`,
  });
  assert.equal(breakpoint.locations.length, 1);
}

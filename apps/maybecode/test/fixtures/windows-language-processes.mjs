import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export async function languageProcessIds(servers) {
  if (process.platform !== "win32") return servers;
  const { stdout } = await promisify(execFile)("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" | Select-Object ProcessId,ParentProcessId,CommandLine)",
  ]);
  const processes = JSON.parse(stdout);
  const ids = new Set(servers);
  for (const pid of ids) {
    const children = processes.filter((child) => child.ParentProcessId === pid);
    if (servers.includes(pid)) {
      assert.ok(children.some((child) => child.CommandLine?.includes("tsserver.js")));
    }
    for (const child of children) ids.add(child.ProcessId);
  }
  return [...ids];
}

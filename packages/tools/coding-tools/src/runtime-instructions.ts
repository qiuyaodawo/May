import { resolve } from "node:path";
import { shellRuntimeInstructions, type ShellToolInfo } from "./shell.js";
import type { CodingExecutionIsolation } from "./execution.js";
import { invalidOption } from "./instruction-errors.js";

/** @experimental */
export interface CodingRuntimeInstructionsOptions {
  readonly workspace: string;
  readonly execution?: CodingExecutionIsolation;
  readonly shell?: ShellToolInfo;
  readonly agentRole?: "main agent" | "sub-agent";
  readonly sessionOrigin?: "new session" | "resumed session" | "historical branch";
  readonly permissionMode?: string;
  readonly assignedRole?: string;
  readonly parentTask?: string;
  readonly historicalSource?: string;
}

/** @experimental */
export function codingRuntimeInstructions(options: Readonly<CodingRuntimeInstructionsOptions>): string {
  if (options.workspace.trim() === "") {
    throw invalidOption("workspace must not be empty");
  }
  const operatingSystem =
    process.platform === "win32"
      ? "Windows"
      : process.platform === "darwin"
        ? "macOS"
        : process.platform === "linux"
          ? "Linux"
          : process.platform;
  const sessionOrigin = options.sessionOrigin ?? "new session";
  const lines = [
    `Workspace: ${resolve(options.workspace)}`,
    `Operating system: ${options.execution?.mode === "container" ? "Linux (container)" : operatingSystem}`,
    ...(options.execution?.mode === "container"
      ? [
          "Execution workspace: /workspace. Shell commands use Linux paths; file tools use workspace-relative paths. Network access is disabled inside the container.",
        ]
      : []),
    ...(options.shell === undefined ? [] : [`Shell: ${options.shell.displayName}`]),
    `Agent role: ${options.agentRole ?? "main agent"}`,
    `Session origin: ${sessionOrigin}`,
  ];
  if (options.permissionMode !== undefined) {
    lines.push(`Permission mode: ${options.permissionMode}`);
  }
  if (options.assignedRole !== undefined) {
    lines.push(`Assigned role: ${options.assignedRole}`);
  }
  if (options.parentTask !== undefined) {
    lines.push(`Parent task: ${options.parentTask}`);
  }
  if (options.historicalSource !== undefined) {
    lines.push(`Source session: ${options.historicalSource}`);
  }
  const sections = [lines.join("\n")];
  if (sessionOrigin === "historical branch") {
    sections.push(
      "The conversation begins from a historical point.\n" +
        "Workspace files may have changed since that point.\n" +
        "Read current files before relying on historical file contents.",
    );
  }
  if (options.shell !== undefined) {
    sections.push(shellRuntimeInstructions(options.shell));
  }
  return sections.join("\n\n");
}

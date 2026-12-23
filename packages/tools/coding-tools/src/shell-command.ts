import { CodingToolError } from "./errors.js";
import type { CodingExecutionEnvironment } from "./execution.js";
import type { ShellKind } from "./shell-kind.js";
import type { ShellOutputMinimizer } from "./shell-minimizer.js";
import { scanShellCommand, type ShellCommandScan } from "./shell-scanner.js";
import { resolveExistingWorkspacePath } from "./workspace-path.js";

/** @experimental */
export interface ShellProfile {
  readonly kind: ShellKind;
  readonly displayName: string;
  readonly executable: string;
  readonly args: (command: string) => readonly string[];
}

/** @experimental */
export interface ShellToolOptions {
  readonly cwd: string;
  readonly execution?: CodingExecutionEnvironment;
  readonly defaultTimeoutMs?: number;
  readonly maxTimeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly profile?: ShellProfile;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly inheritEnv?: boolean;
  readonly envAllowlist?: readonly string[];
  readonly envDenylist?: readonly string[];
  readonly outputArtifactDirectory?: string;
  readonly outputMinimizer?: true | ShellOutputMinimizer;
  readonly denyUnverifiableCommands?: boolean;
  readonly guardDestructiveGit?: boolean;
  readonly authorizeCommand?: (scan: ShellCommandScan, signal: AbortSignal) => boolean | Promise<boolean>;
}

export async function prepareShellCommand(
  command: string,
  options: ShellToolOptions,
  profile: ShellProfile,
  signal: AbortSignal,
) {
  if (signal.aborted) {
    throw new CodingToolError("CODING_TOOL_CANCELLED", "shell: command was cancelled");
  }
  const workspace = await resolveExistingWorkspacePath(options.cwd, ".");
  const scan = scanShellCommand(command, profile.kind);
  if (
    (options.denyUnverifiableCommands === true ||
      options.guardDestructiveGit === true ||
      options.authorizeCommand !== undefined) &&
    scan.unverifiable
  ) {
    throw new CodingToolError("CODING_TOOL_COMMAND_DENIED", "shell: command syntax cannot be verified");
  }
  if (options.guardDestructiveGit === true && scan.destructiveGit.length > 0) {
    throw new CodingToolError(
      "CODING_TOOL_COMMAND_DENIED",
      `shell: shared workspace disallows ${scan.destructiveGit.join(", ")}`,
    );
  }
  if (options.authorizeCommand !== undefined && !(await options.authorizeCommand(scan, signal))) {
    throw new CodingToolError("CODING_TOOL_COMMAND_DENIED", "shell: command was denied by the host");
  }
  signal.throwIfAborted();
  return { workspace, scan };
}

export function validateShellProfile(profile: ShellProfile): ShellProfile {
  if (profile.displayName.trim() === "") {
    throw new TypeError("Shell profile displayName cannot be empty");
  }
  if (profile.executable.trim() === "") {
    throw new TypeError("Shell profile executable cannot be empty");
  }
  return profile;
}

export function shellEnvironment(options: ShellToolOptions): Record<string, string> {
  const normalize = (key: string) => (process.platform === "win32" ? key.toUpperCase() : key);
  const allowed = options.envAllowlist?.map(normalize);
  const denied = (options.envDenylist ?? []).map(normalize);
  const result: Record<string, string> = {};
  if (options.inheritEnv !== false && options.execution?.isolation.mode !== "container")
    for (const [key, value] of Object.entries(process.env)) {
      if (allowed !== undefined && !allowed.includes(normalize(key))) continue;
      if (denied.includes(normalize(key)) || /(?:TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|APIKEY)/iu.test(key))
        continue;
      if (value !== undefined) result[key] = value;
    }
  for (const [key, value] of Object.entries(options.env ?? {})) {
    const old = Object.keys(result).find((entry) => normalize(entry) === normalize(key));
    if (old !== undefined) delete result[old];
    if (value !== undefined && !denied.includes(normalize(key))) result[key] = value;
  }
  return result;
}

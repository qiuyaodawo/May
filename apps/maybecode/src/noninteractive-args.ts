import { omitUndefined } from "@sortedyuan/may/core";
import { MaybeCodeUsageError } from "./errors.js";

interface ConnectionOptions {
  readonly maxSteps?: number;
  readonly configPath?: string;
  readonly model?: string;
  readonly workspace?: string;
  readonly permissionMode: "default" | "yolo";
}

export interface MaybeCodeAcpCommand extends ConnectionOptions {
  readonly type: "acp";
}

export interface MaybeCodeHeadlessCommand extends ConnectionOptions {
  readonly type: "run";
  readonly prompt?: string;
  readonly autoResume: boolean;
  readonly sessionId?: string;
  readonly format: "text" | "json";
  readonly worktree?: string | true;
}

export function parseNoninteractiveArgs(
  type: "run" | "acp",
  args: readonly string[],
): MaybeCodeHeadlessCommand | MaybeCodeAcpCommand | { readonly type: "help" } {
  const options = new Map<string, string>();
  const seen = new Set<string>();
  let prompt: string | undefined;
  let worktree: string | true | undefined;
  let positionalOnly = false;
  const setPrompt = (value: string) => {
    if (prompt !== undefined) throw new MaybeCodeUsageError("Specify one prompt");
    prompt = value;
  };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined) break;
    if (!positionalOnly && arg === "--" && type === "run") {
      positionalOnly = true;
      continue;
    }
    if (type === "run" && (positionalOnly || arg === "-" || !arg.startsWith("-"))) {
      setPrompt(arg);
      continue;
    }
    if (arg === "--help" || arg === "-h") return { type: "help" };
    const option =
      ({ "-c": "--continue", "-r": "--resume", "--session": "--resume", "-p": "--print" } as Record<string, string>)[
        arg
      ] ?? arg;
    if (seen.has(option)) throw new MaybeCodeUsageError(`${option} may only be specified once`);
    seen.add(option);
    if (option === "--yolo" || option === "--no-yolo") continue;
    if (type === "run" && option === "--continue") continue;
    if (type === "run" && option === "--worktree") {
      const name = args[index + 1];
      worktree = name && !name.startsWith("-") ? name : true;
      if (typeof worktree === "string") index++;
      continue;
    }
    if (
      !["--config", "--model", "--workspace", "--max-steps"].includes(option) &&
      !(type === "run" && ["--print", "--resume", "--format"].includes(option))
    ) {
      throw new MaybeCodeUsageError(`Unknown ${type} option "${option}"`);
    }
    const value = args[++index];
    if (value === undefined || !value.trim() || (value.startsWith("-") && !(option === "--print" && value === "-"))) {
      throw new MaybeCodeUsageError(`${option} requires a value`);
    }
    if (option === "--print") setPrompt(value);
    else options.set(option, value);
  }
  if (seen.has("--yolo") && seen.has("--no-yolo")) {
    throw new MaybeCodeUsageError("Specify only one of --yolo and --no-yolo");
  }
  const permissionMode = seen.has("--yolo") ? "yolo" : "default";
  const maxSteps = options.get("--max-steps");
  if (maxSteps !== undefined && (!/^[1-9]\d*$/u.test(maxSteps) || !Number.isSafeInteger(Number(maxSteps)))) {
    throw new MaybeCodeUsageError("--max-steps requires a positive integer");
  }
  const connection = omitUndefined({
    maxSteps: maxSteps === undefined ? undefined : Number(maxSteps),
    configPath: options.get("--config"),
    model: options.get("--model"),
    workspace: options.get("--workspace"),
  });
  if (type === "acp") return { type, ...connection, permissionMode };
  const format = options.get("--format") ?? "text";
  if (format !== "text" && format !== "json") throw new MaybeCodeUsageError("--format requires text or json");
  const sessionId = options.get("--resume");
  const autoResume = seen.has("--continue");
  if (autoResume && sessionId !== undefined)
    throw new MaybeCodeUsageError("--continue and --resume cannot be combined");
  if (worktree !== undefined && (sessionId !== undefined || autoResume)) {
    throw new MaybeCodeUsageError("To resume a worktree session, pass its directory to --workspace");
  }
  return {
    type,
    ...connection,
    ...omitUndefined({ prompt, sessionId, worktree }),
    permissionMode,
    autoResume,
    format,
  };
}

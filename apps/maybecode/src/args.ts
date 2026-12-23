import { omitUndefined } from "@sortedyuan/may/core";
import { MaybeCodeUsageError } from "./errors.js";
import {
  parseNoninteractiveArgs,
  type MaybeCodeAcpCommand,
  type MaybeCodeHeadlessCommand,
} from "./noninteractive-args.js";
import type { MaybeCodePermissionMode } from "./policy.js";

export const MAYBE_CODE_USAGE = `MaybeCode

Usage:
  maybecode [options] [workspace]
  maybecode run [options] [prompt]
  maybecode -p, --print <prompt> [options]
  maybecode acp [--config <path>] [--model <name>] [--workspace <path>] [--max-steps <n>] [--yolo]
  maybecode mcp <login|logout|status> <server-id> [--config <path>]
  maybecode team run <prompt> [--workspace <path>] [--config <path>] [--model <name>]
  maybecode team <resume|status|cancel> <id> [--data-directory <path>]
  maybecode team verify <id> [--data-directory <path>]
  maybecode team retry <id> --task <task-id> --finding <text> [--confirm <digest>]
  maybecode team reconcile <id> --resolution <json-file> [--confirm <digest>]
  maybecode team diff <id> --tasks <task-a,task-b>
  maybecode team apply <id> --patch <patch-id> --confirm <digest>

Options:
  --config <path>      Load another May config file
  --model <name>       Use a named model profile
  --yolo               Auto-approve tool requests, preserving explicit denials
  --no-yolo            Use normal approvals, overriding configuration
  --ui <name>          UI implementation: retained (default), inline, or web
  --port <number>      Local Web UI port (default: 3940; requires --ui web)
  --ready-json         Emit one ready JSON line and exit on stdin EOF (requires --ui web)
  -c, --continue       Continue the most recent session for this workspace
  -r, --resume <id>    Resume a specific session (--session is an alias)
  -h, --help           Show this help

Run and print options:
  --format <text|json>  Stream text or JSONL (default: text)
  --workspace <path>   Use the given workspace
  --worktree [name]    Create a detached Git worktree (use -- before the prompt to omit the name)
  --max-steps <number> Limit the number of steps
  -p -                 Read the prompt from stdin

MCP login prints a browser authorization URL and waits for a local callback.
Web mode requires MAYBECODE_CONTROL_TOKEN (32..256 printable ASCII characters).
The Web host listens only on 127.0.0.1; closing a page does not cancel its run.
MCP commands also accept --workspace <path>; login accepts repeated --scope <scope>.
Team mode defaults to read-only; --mode coding permits edits in isolated copies only.
Team run accepts --max-model-calls <n>, --max-total-tokens <n>, and --max-concurrent <n>.
Use --preset <supervisor|pipeline|parallel> or --plan <json-file> for team orchestration.
--allow-checks explicitly authorizes exact configured test processes (not an OS sandbox).
Retry/reconcile preview a digest first; confirmation records changes without starting agents.
All team control commands accept --data-directory <path>. Apply is host-only and explicit.
`;

export interface MaybeCodeHelpCommand {
  readonly type: "help";
}

export interface MaybeCodeStartCommand {
  readonly permissionMode?: MaybeCodePermissionMode;
  readonly type: "start";
  readonly workspace?: string;
  readonly configPath?: string;
  readonly model?: string;
  readonly sessionId?: string;
  readonly autoResume: boolean;
  readonly ui: MaybeCodeUI;
  readonly port?: number;
  readonly readyJson?: boolean;
}

export type MaybeCodeUI = "retained" | "inline" | "web";

export interface MaybeCodeMcpCommand {
  readonly type: "mcp";
  readonly action: "login" | "logout" | "status";
  readonly serverId: string;
  readonly configPath?: string;
  readonly workspace?: string;
  readonly scopes?: readonly string[];
}

export interface MaybeCodeTeamCommand {
  readonly type: "team";
  readonly action: "run" | "resume" | "status" | "cancel" | "verify" | "retry" | "reconcile" | "diff" | "apply";
  readonly value: string;
  readonly workspace?: string;
  readonly configPath?: string;
  readonly model?: string;
  readonly dataDirectory?: string;
  readonly maxModelCalls?: number;
  readonly maxTotalTokens?: number;
  readonly maxConcurrent?: number;
  readonly preset?: "supervisor" | "pipeline" | "parallel";
  readonly planPath?: string;
  readonly mode?: "read-only" | "coding";
  readonly allowChecks?: boolean;
  readonly task?: string;
  readonly tasks?: string;
  readonly finding?: string;
  readonly resolutionPath?: string;
  readonly patch?: string;
  readonly confirm?: string;
}

export type MaybeCodeCommand =
  | MaybeCodeHelpCommand
  | MaybeCodeStartCommand
  | MaybeCodeMcpCommand
  | MaybeCodeTeamCommand
  | MaybeCodeHeadlessCommand
  | MaybeCodeAcpCommand;

export function parseMaybeCodeArgs(args: readonly string[]): MaybeCodeCommand {
  if (args[0] === "mcp") return parseMcpCommand(args.slice(1));
  if (args[0] === "team") return parseTeamCommand(args.slice(1));
  if (args[0] === "run" || args[0] === "acp") return parseNoninteractiveArgs(args[0], args.slice(1));
  if (args.includes("-p") || args.includes("--print")) return parseNoninteractiveArgs("run", args);
  let workspace: string | undefined;
  let configPath: string | undefined;
  let model: string | undefined;
  let sessionId: string | undefined;
  let ui: MaybeCodeUI | undefined;
  let port: number | undefined;
  let readyJson: boolean | undefined;
  let continueLatest = false;
  let permissionMode: MaybeCodePermissionMode | undefined;

  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === undefined) throw new MaybeCodeUsageError("Expected an argument");
    if (argument === "--help" || argument === "-h") return { type: "help" };
    if (argument === "--yolo" || argument === "--no-yolo") {
      if (permissionMode !== undefined) throw new MaybeCodeUsageError("Specify only one of --yolo or --no-yolo, once");
      permissionMode = argument === "--yolo" ? "yolo" : "default";
      continue;
    }
    if (argument === "--continue" || argument === "-c") {
      if (continueLatest) {
        throw new MaybeCodeUsageError("--continue may only be specified once");
      }
      continueLatest = true;
      continue;
    }
    if (argument === "--config") {
      configPath = setOption("--config", configPath, readValue(args, ++index, "--config"));
      continue;
    }
    if (argument === "--model") {
      model = setOption("--model", model, readValue(args, ++index, "--model"));
      continue;
    }
    if (argument === "--ui") {
      const value = readValue(args, ++index, "--ui");
      if (value !== "retained" && value !== "inline" && value !== "web") {
        throw new MaybeCodeUsageError('--ui must be "retained", "inline", or "web"');
      }
      if (ui !== undefined) {
        throw new MaybeCodeUsageError("--ui may only be specified once");
      }
      ui = value;
      continue;
    }
    if (argument === "--port") {
      const value = readValue(args, ++index, "--port");
      if (port !== undefined || !/^\d+$/.test(value) || Number(value) > 65535)
        throw new MaybeCodeUsageError("--port requires one integer from 0 to 65535");
      port = Number(value);
      continue;
    }
    if (argument === "--ready-json") {
      if (readyJson) throw new MaybeCodeUsageError("--ready-json may only be specified once");
      readyJson = true;
      continue;
    }
    if (argument === "--resume" || argument === "-r" || argument === "--session") {
      sessionId = setOption("--resume", sessionId, readValue(args, ++index, "--resume"));
      continue;
    }
    if (argument.startsWith("-")) {
      throw new MaybeCodeUsageError(`Unknown option "${argument}"`);
    }
    if (workspace !== undefined) {
      throw new MaybeCodeUsageError("Only one workspace may be specified");
    }
    workspace = argument;
  }

  if (continueLatest && sessionId !== undefined) {
    throw new MaybeCodeUsageError("--continue and --resume cannot be used together");
  }
  if (port !== undefined && ui !== "web") throw new MaybeCodeUsageError("--port requires --ui web");
  if (readyJson && ui !== "web") throw new MaybeCodeUsageError("--ready-json requires --ui web");

  return omitUndefined({
    type: "start",
    permissionMode,
    autoResume: continueLatest,
    ui: ui ?? "retained",
    port,
    readyJson,
    workspace,
    configPath,
    model,
    sessionId,
  });
}

function parseTeamCommand(args: readonly string[]): MaybeCodeTeamCommand | MaybeCodeHelpCommand {
  if (args.includes("--help") || args.includes("-h")) return { type: "help" };
  const [action, value] = args;
  if (
    action === undefined ||
    !["run", "resume", "status", "cancel", "verify", "retry", "reconcile", "diff", "apply"].includes(action) ||
    !value?.trim() ||
    value.startsWith("--")
  ) {
    throw new MaybeCodeUsageError("Use team run <prompt> or a team control command with <id>; see --help");
  }
  if (action !== "run" && !/^[A-Za-z0-9_-]{1,128}$/u.test(value)) throw new MaybeCodeUsageError("Invalid team id");
  const strings: Record<string, string> = {};
  const numbers: Record<string, number> = {};
  let allowChecks: boolean | undefined;
  for (let index = 2; index < args.length; index++) {
    const option = args[index];
    if (option === undefined) throw new MaybeCodeUsageError("Expected a team option");
    if (option === "--allow-checks" && action === "run") {
      if (allowChecks) throw new MaybeCodeUsageError("--allow-checks may only be specified once");
      allowChecks = true;
      continue;
    }
    const options: Record<string, readonly [string, readonly string[]]> = {
      "--workspace": ["workspace", ["run"]],
      "--config": ["configPath", ["run"]],
      "--model": ["model", ["run"]],
      "--data-directory": ["dataDirectory", [action]],
      "--preset": ["preset", ["run"]],
      "--plan": ["planPath", ["run"]],
      "--mode": ["mode", ["run"]],
      "--task": ["task", ["retry"]],
      "--tasks": ["tasks", ["diff"]],
      "--finding": ["finding", ["retry"]],
      "--resolution": ["resolutionPath", ["reconcile"]],
      "--patch": ["patch", ["apply"]],
      "--confirm": ["confirm", ["retry", "reconcile", "apply"]],
    };
    const [key, actions] = options[option] ?? [];
    if (key && actions?.includes(action)) {
      strings[key] = setOption(option, strings[key], readValue(args, ++index, option));
      continue;
    }
    const numericKey = (
      {
        "--max-model-calls": "maxModelCalls",
        "--max-total-tokens": "maxTotalTokens",
        "--max-concurrent": "maxConcurrent",
      } as Record<string, string>
    )[option];
    if (numericKey && action === "run") {
      if (numbers[numericKey] !== undefined) throw new MaybeCodeUsageError(`${option} may only be specified once`);
      const raw = readValue(args, ++index, option);
      const number = Number(raw);
      if (
        !/^\d+$/u.test(raw) ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        (numericKey === "maxConcurrent" && number > 8)
      ) {
        throw new MaybeCodeUsageError(
          `${option} requires a positive integer${numericKey === "maxConcurrent" ? " no greater than 8" : ""}`,
        );
      }
      numbers[numericKey] = number;
      continue;
    }
    throw new MaybeCodeUsageError(`Unsupported team option "${option}"`);
  }
  if (strings.preset && !["supervisor", "pipeline", "parallel"].includes(strings.preset))
    throw new MaybeCodeUsageError("Unknown team preset");
  if (strings.mode && !["read-only", "coding"].includes(strings.mode))
    throw new MaybeCodeUsageError("--mode requires read-only or coding");
  if (strings.preset && strings.planPath) throw new MaybeCodeUsageError("--preset and --plan cannot be combined");
  if (action === "retry" && (!strings.task || !strings.finding))
    throw new MaybeCodeUsageError("retry requires --task and --finding");
  if (action === "reconcile" && !strings.resolutionPath)
    throw new MaybeCodeUsageError("reconcile requires --resolution");
  if (action === "diff" && !strings.tasks) throw new MaybeCodeUsageError("diff requires --tasks");
  if (action === "apply" && (!strings.patch || !strings.confirm))
    throw new MaybeCodeUsageError("apply requires --patch and --confirm");
  if (strings.confirm && !/^[a-f0-9]{64}$/u.test(strings.confirm))
    throw new MaybeCodeUsageError("--confirm requires the exact SHA256 review digest");
  return {
    type: "team",
    action: action as MaybeCodeTeamCommand["action"],
    value,
    ...strings,
    ...numbers,
    ...(allowChecks ? { allowChecks } : {}),
  } as MaybeCodeTeamCommand;
}

function parseMcpCommand(args: readonly string[]): MaybeCodeMcpCommand | MaybeCodeHelpCommand {
  if (args.includes("--help") || args.includes("-h")) return { type: "help" };
  const [action, serverId] = args;
  if (!["login", "logout", "status"].includes(action ?? "") || !serverId || !/^[A-Za-z0-9_-]+$/u.test(serverId)) {
    throw new MaybeCodeUsageError("Use mcp <login|logout|status> <server-id>");
  }
  let configPath: string | undefined;
  let workspace: string | undefined;
  const scopes: string[] = [];
  for (let i = 2; i < args.length; i++) {
    const name = args[i];
    if (name === undefined) throw new MaybeCodeUsageError("Expected an MCP option");
    if (name === "--config") configPath = setOption(name, configPath, readValue(args, ++i, name));
    else if (name === "--workspace") workspace = setOption(name, workspace, readValue(args, ++i, name));
    else if (name === "--scope" && action === "login") scopes.push(readValue(args, ++i, name));
    else throw new MaybeCodeUsageError(`Unsupported MCP option "${name}"`);
  }
  return {
    type: "mcp",
    action: action as MaybeCodeMcpCommand["action"],
    serverId,
    ...omitUndefined({ configPath, workspace }),
    ...(scopes.length === 0 ? {} : { scopes }),
  };
}

function readValue(args: readonly string[], index: number, option: string): string {
  const value = args[index];
  if (value === undefined || value.trim() === "" || value.startsWith("-")) {
    throw new MaybeCodeUsageError(`${option} requires a value`);
  }
  return value;
}

function setOption(option: string, current: string | undefined, value: string): string {
  if (current !== undefined) {
    throw new MaybeCodeUsageError(`${option} may only be specified once`);
  }
  return value;
}

import { basename } from "node:path";
import type { ShellKind } from "./shell-kind.js";

/** @experimental */
export interface ShellCommandScan {
  readonly commands: readonly {
    readonly words: readonly string[];
    readonly permissionPrefix: string;
    readonly directoryTarget?: string;
    readonly redirections: readonly { readonly operator: string; readonly target: string }[];
  }[];
  readonly unverifiable: boolean;
  readonly destructiveGit: readonly string[];
}

type Token = { readonly value: string; readonly type: "word" | "separator" | "redirection" };

const opaqueCommands = new Set([
  ".",
  "source",
  "eval",
  "exec",
  "command",
  "env",
  "builtin",
  "alias",
  "sudo",
  "bash",
  "sh",
  "dash",
  "ash",
  "ksh",
  "csh",
  "tcsh",
  "zsh",
  "fish",
  "cmd",
  "powershell",
  "pwsh",
  "invoke-expression",
  "iex",
  "invoke-command",
  "icm",
  "invoke-item",
  "ii",
  "start-process",
  "start",
  "saps",
  "timeout",
  "nohup",
  "function",
  "for",
  "while",
  "until",
  "foreach",
  "if",
  "switch",
  "case",
  "try",
  "trap",
  "xargs",
  "call",
  "export",
  "set",
  "unset",
  "set-alias",
  "sal",
  "new-alias",
  "nal",
]);
const locations = new Set(["cd", "chdir", "sl", "pushd", "popd", "set-location", "push-location", "pop-location"]);

function tokenize(command: string, kind: ShellKind): { tokens: Token[]; unverifiable: boolean } {
  const tokens: Token[] = [];
  let word = "";
  let inWord = false;
  let quote = "";
  let unverifiable = kind === "custom";
  const flush = () => {
    if (inWord) tokens.push({ value: word, type: "word" });
    word = "";
    inWord = false;
  };
  for (let index = 0; index < command.length; index++) {
    const char = command.charAt(index);
    const pair = command.slice(index, index + 2);
    if (
      (kind === "bash" && char === "\\" && quote !== "'") ||
      (kind === "powershell" && char === "`" && quote !== "'")
    ) {
      const escaped = command.charAt(++index);
      if (/^[\r\n]?$/u.test(escaped) || quote === '"') unverifiable = true;
      word += escaped;
      inWord = true;
    } else if (quote !== "") {
      if (char === quote && kind === "powershell" && pair === quote.repeat(2)) {
        word += char;
        index++;
      } else if (char === quote) quote = "";
      else {
        if (quote === '"' && /[$`]/u.test(char)) unverifiable = true;
        word += char;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
    } else if (["&&", "||", "\r\n"].includes(pair) || /[;|\r\n]/u.test(char)) {
      flush();
      const value = ["&&", "||", "\r\n"].includes(pair) ? pair : char;
      tokens.push({ value, type: "separator" });
      index += value.length - 1;
    } else if (/\s/u.test(char)) flush();
    else if (char === ">" || char === "<") {
      const descriptor = /^\d+$/u.test(word) ? word : "";
      if (descriptor !== "") {
        word = "";
        inWord = false;
      }
      if (pair !== ">>" && /[&(<]/u.test(pair.charAt(1))) unverifiable = true;
      flush();
      const value = descriptor + (pair === ">>" ? pair : char);
      tokens.push({ value, type: "redirection" });
      if (pair === ">>") index++;
    } else {
      if (/[$`&(){}\[\]*?!~#@,%\u0000]/u.test(char)) unverifiable = true;
      word += char;
      inWord = true;
    }
  }
  if (quote !== "") unverifiable = true;
  flush();
  return { tokens, unverifiable };
}

/** Analyze literal command segments and flag syntax that requires a shell to interpret. @experimental */
export function scanShellCommand(command: string, kind: ShellKind): ShellCommandScan {
  const { tokens, unverifiable: lexicalRisk } = tokenize(command, kind);
  let unverifiable = lexicalRisk;
  const commands: ShellCommandScan["commands"][number][] = [];
  const destructiveGit: string[] = [];
  let words: string[] = [];
  let redirections: { operator: string; target: string }[] = [];
  let operator: string | undefined;
  function flush() {
    const executable = words[0];
    if (operator !== undefined || (executable === undefined && redirections.length > 0)) unverifiable = true;
    if (executable !== undefined) {
      const normalizedExecutable = executable.replaceAll("\\", "/");
      const hasDirectoryPrefix = normalizedExecutable.includes("/");
      const name = basename(normalizedExecutable)
        .replace(/\.(?:exe|cmd|bat|ps1)$/iu, "")
        .toLowerCase();
      if (!/^[\w.\/-]+$/u.test(normalizedExecutable) || opaqueCommands.has(name)) unverifiable = true;
      let args = words.slice(1);
      let directoryTarget: string | undefined;
      if (locations.has(name)) {
        const targetArgs =
          args[0]?.toLowerCase() === "-literalpath" || args[0]?.toLowerCase() === "-path" ? args.slice(1) : args;
        directoryTarget = targetArgs[0];
        if (targetArgs.length !== 1 || directoryTarget?.startsWith("-")) unverifiable = true;
      }
      if (name === "git") {
        if (args[0] === "-C" && args[1] !== undefined) {
          directoryTarget = args[1];
          args = args.slice(2);
        }
        const verb = args[0];
        if (verb === undefined || verb.startsWith("-")) unverifiable = true;
        const reason = destructiveGitAction(verb, args.slice(1));
        if (reason !== undefined) destructiveGit.push(reason);
      }
      const subcommand = args[0];
      const hierarchical = !hasDirectoryPrefix && ["git", "docker", "npm", "pnpm", "cargo", "node"].includes(name);
      if (hasDirectoryPrefix && ["git", "docker", "npm", "pnpm", "cargo", "node"].includes(name)) unverifiable = true;
      if (
        (name === "node" && args.some((arg) => /^(?:-[epr]|--(?:eval|print|require|import)(?:=|$))/u.test(arg))) ||
        (/^(?:python[\d.]*|ruby|perl)$/u.test(name) && args.some((arg) => /^-[ce]/u.test(arg)))
      )
        unverifiable = true;
      const prefix =
        hierarchical && subcommand !== undefined && (/^[a-z][\w-]*$/u.test(subcommand) || subcommand === "--test")
          ? `${name} ${subcommand}`
          : executable;
      commands.push({
        words,
        redirections,
        permissionPrefix: `${prefix} *`,
        ...(directoryTarget === undefined ? {} : { directoryTarget }),
      });
    }
    words = [];
    redirections = [];
    operator = undefined;
  }
  for (const token of tokens) {
    if (token.type === "separator") flush();
    else if (token.type === "redirection") {
      if (operator !== undefined) unverifiable = true;
      operator = token.value;
    } else if (operator !== undefined) {
      redirections.push({ operator, target: token.value });
      operator = undefined;
    } else words.push(token.value);
  }
  flush();
  return { commands, unverifiable: unverifiable || commands.length === 0, destructiveGit };
}

function destructiveGitAction(verb: string | undefined, args: readonly string[]): string | undefined {
  const shortFlag = (flag: string) => args.some((word) => /^-[^-]/u.test(word) && word.slice(1).includes(flag));
  const positionals = args.filter((word) => !word.startsWith("-"));
  if (verb === "reset" && (args.includes("--hard") || args.includes("--merge")))
    return `git reset ${args.includes("--hard") ? "--hard" : "--merge"}`;
  if (verb === "rebase") return "git rebase";
  if (verb === "clean" && (shortFlag("f") || args.includes("--force"))) return "git clean --force";
  if (
    verb === "checkout" &&
    (args.includes("--") ||
      shortFlag("f") ||
      args.includes("--force") ||
      positionals.includes(".") ||
      (!shortFlag("b") && !shortFlag("B") && !args.includes("--orphan") && positionals.length >= 2))
  )
    return "git checkout of workspace files";
  if (verb === "switch" && (shortFlag("f") || args.includes("--force") || args.includes("--discard-changes")))
    return "git switch --discard-changes";
  if (verb === "branch" && shortFlag("D")) return "git branch -D";
  if (verb === "restore") return "git restore";
  if (
    verb === "push" &&
    (shortFlag("f") ||
      shortFlag("d") ||
      args.includes("--delete") ||
      args.some((word) => /^--force(?:-with-lease|-if-includes)?(?:=|$)|^[+:]/u.test(word)))
  )
    return "git force or destructive push";
  return undefined;
}

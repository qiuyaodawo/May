import type { ShellCommandScan } from "./shell-scanner.js";

/** @experimental */
export type ShellOutputMinimizer = (
  text: string,
  context: {
    readonly command: string;
    readonly channel: "stdout" | "stderr";
    readonly scan: ShellCommandScan;
  },
) => string;

/** @experimental */
export const minimizeShellOutput: ShellOutputMinimizer = (text, { scan }) => {
  if (scan.unverifiable || scan.commands.length !== 1) return text;
  const prefix = scan.commands[0]?.permissionPrefix;
  if (prefix === undefined) return text;
  let noise: RegExp;
  if (prefix === "git status *") {
    noise = /^\s*\(use "git (?:add|restore|checkout|reset)(?:\s|")[^\r\n]*\)$/u;
  } else if (prefix === "git diff *") {
    noise = /^index [a-f\d]+\.\.[a-f\d]+(?: \d+)?$/u;
  } else if (/^(?:pnpm |npm |node --test |vitest )/u.test(prefix)) {
    noise =
      /^(?:Progress: resolved \d+|\s*Packages: \+\d+|npm (?:http fetch|verbose) |\s*# duration_ms: [\d.]+\s*$|\s*✓ .+)/u;
  } else if (prefix === "tsc *") {
    noise = /^\s*(?:Projects in this build:|Project '.+' is up to date because|Building project ')/u;
  } else if (prefix.startsWith("cargo ")) {
    noise = /^\s*(?:Compiling|Checking|Downloading|Downloaded|Fresh)\s+/u;
  } else return text;

  return text
    .split(/(?<=\n)|(?<=\r)(?!\n)/u)
    .filter((line) => {
      const content = line.replace(/(?:\r\n|\r|\n)$/u, "");
      return /\b(?:error|fail(?:ed|ure)?|warn(?:ing)?)\b/iu.test(content) || !noise.test(content);
    })
    .join("");
};

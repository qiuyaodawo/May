import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseSkill } from "@sortedyuan/may/skills";
import type { SlashCommandDefinition } from "@sortedyuan/ui-client/slash-commands";
import { isAgentMode, type MaybeCodeAgentMode } from "./agent-mode.js";
import { commandFilePath, fileInfo, readCommandFile } from "./command-files.js";

const COMMAND_LIMIT = 64 * 1024;
const INLINE_LIMIT = 32 * 1024;
const EXPANSION_LIMIT = 256 * 1024;
const MAX_INLINE_DEPTH = 3;
const VALID_NAME = /^[a-z0-9][a-z0-9_-]*$/iu;

export interface CustomCommand extends SlashCommandDefinition<`/${string}`> {
  readonly prompt: string;
  readonly mode?: MaybeCodeAgentMode;
}

export async function discoverCustomCommands(
  workspace: string,
  userDirectory = homedir(),
  isReserved: (name: string) => boolean = () => false,
): Promise<readonly CustomCommand[]> {
  const definitions = new Map<string, CustomCommand>();
  for (const root of new Set([userDirectory, workspace])) {
    const dotMay = await fileInfo(join(root, ".may"));
    if (!dotMay?.isDirectory() || dotMay.isSymbolicLink()) continue;
    const directory = await commandFilePath(root, ".may/commands").catch((error: unknown) => {
      if (error instanceof Error && error.message.startsWith("Workspace path uses a link:")) return undefined;
      throw error;
    });
    if (directory !== undefined && (await fileInfo(directory))?.isDirectory()) {
      await discoverDirectory(directory, [], definitions, isReserved);
    }
  }
  return [...definitions.values()].sort((left, right) => left.name.localeCompare(right.name));
}

async function discoverDirectory(
  directory: string,
  parents: readonly string[],
  definitions: Map<string, CustomCommand>,
  isReserved: (name: string) => boolean,
): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && VALID_NAME.test(entry.name)) {
      await discoverDirectory(join(directory, entry.name), [...parents, entry.name], definitions, isReserved);
    }
    const stem = entry.name.slice(0, -3);
    if (!entry.isFile() || !entry.name.endsWith(".md") || !VALID_NAME.test(stem)) continue;
    const name: `/${string}` = `/${[...parents, stem].join(":").toLowerCase()}`;
    if (isReserved(name)) continue;
    const path = join(directory, entry.name);
    const info = await fileInfo(path);
    if (!info?.isFile() || info.nlink > 1 || info.size > COMMAND_LIMIT) continue;
    definitions.set(name, parseCustomCommand(name, await readCommandFile(path, COMMAND_LIMIT)));
  }
}

function parseCustomCommand(name: CustomCommand["name"], source: string): CustomCommand {
  const text = source.replace(/^\uFEFF/u, "");
  const frontmatter = /^---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/mu.exec(text);
  if (!frontmatter || frontmatter.index !== 0) {
    if (/^---\r?\n/u.test(text)) throw new Error(`Unclosed YAML frontmatter in ${name}`);
    return { name, usage: `${name} [arguments]`, description: "Custom command", prompt: text };
  }
  const yaml = frontmatter[1]?.trimEnd() ?? "";
  const fields = yaml.trim()
    ? parseSkill(
        `---\nname: command\ndescription: Command template\nmetadata:\n${yaml
          .split(/\r?\n/u)
          .map((line) => `  ${line}`)
          .join("\n")}\n---\nCommand template`,
      ).metadata
    : undefined;
  const mode = fields?.mode;
  if (mode !== undefined && !isAgentMode(mode)) throw new Error(`${name} mode must be build or plan`);
  return {
    name,
    description: fields?.description ?? "Custom command",
    usage: `${name} [arguments]`,
    prompt: text.slice(frontmatter[0].length),
    ...(mode === undefined ? {} : { mode }),
  };
}

export async function expandCustomCommand(
  command: CustomCommand,
  argumentsText: string,
  workspace: string,
): Promise<string> {
  const arguments_ = splitCommandWords(argumentsText);
  let bytes = 0;
  const append = (chunks: string[], text: string) => {
    bytes += Buffer.byteLength(text);
    if (bytes > EXPANSION_LIMIT) throw new Error("Custom command expansion exceeds 256 KiB");
    chunks.push(text);
  };
  const chunks: string[] = [];
  const expand = async (text: string, depth: number): Promise<void> => {
    let fence: string | undefined;
    for (const line of text.match(/[^\n]*\n|[^\n]+$/gu) ?? []) {
      const marker = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/u.exec(line);
      if (marker?.[1] || fence) {
        const token = marker?.[1];
        if (!fence && token && (!token.startsWith("`") || !marker?.[2]?.includes("`"))) fence = token;
        else if (fence && token && token.startsWith(fence) && !marker?.[2]?.trim()) fence = undefined;
        append(chunks, line);
        continue;
      }
      const tokens = /\$(ARGUMENTS|[1-9])(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_@])@([\p{L}\p{N}_./\\:-]+)/gu;
      let index = 0;
      for (const match of line.matchAll(tokens)) {
        append(chunks, line.slice(index, match.index));
        index = match.index + match[0].length;
        const [, argument, path] = match;
        if (path !== undefined) {
          if (depth === MAX_INLINE_DEPTH) throw new Error(`File inlining exceeds ${MAX_INLINE_DEPTH} levels: ${path}`);
          await expand(await readCommandFile(await commandFilePath(workspace, path), INLINE_LIMIT), depth + 1);
        } else if (depth === 0) {
          append(chunks, argument === "ARGUMENTS" ? argumentsText : (arguments_[Number(argument) - 1] ?? ""));
        } else {
          append(chunks, match[0]);
        }
      }
      append(chunks, line.slice(index));
    }
  };
  await expand(command.prompt, 0);
  const result = chunks.join("");
  if (!result.trim()) throw new Error(`${command.name} expanded to an empty prompt`);
  return result;
}

export function splitCommandWords(text: string): readonly string[] {
  const words: string[] = [];
  let word = "";
  let quote: string | undefined;
  let started = false;
  for (const char of text) {
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      else word += char;
    } else if (!started && (char === "'" || char === '"')) {
      started = true;
      quote = char;
    } else if (/\s/u.test(char)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      started = true;
      word += char;
    }
  }
  if (quote !== undefined) throw new Error("Unclosed quote in command arguments");
  if (started) words.push(word);
  return words;
}

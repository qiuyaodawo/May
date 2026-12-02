import { CodingToolError } from "./errors.js";
import { diffLines } from "./line-diff.js";

interface Match {
  readonly start: number;
  readonly end: number;
}

const punctuation: Readonly<Record<string, string>> = {
  "‘": "'",
  "’": "'",
  "“": '"',
  "”": '"',
  "‐": "-",
  "‑": "-",
  "–": "-",
  "—": "-",
  "−": "-",
  "\u00a0": " ",
  "\u202f": " ",
};

function normalize(text: string): string {
  return text.replace(/[‘’“”‐‑–—−\u00a0\u202f]/gu, (character) => punctuation[character] ?? character);
}

function find(text: string, needle: string, all: boolean, map?: readonly number[]): Match[] {
  if (needle.length === 0) return [];
  const matches: Match[] = [];
  let offset = 0;
  while (offset <= text.length - needle.length) {
    const start = text.indexOf(needle, offset);
    if (start < 0) break;
    const end = start + needle.length;
    matches.push({ start: map?.[start] ?? start, end: (map?.[end - 1] ?? end - 1) + 1 });
    if (!all && matches.length === 2) break;
    offset = all ? end : start + 1;
  }
  return matches;
}

function trimLines(source: string): { text: string; offsets: number[] } {
  const offsets: number[] = [];
  const parts: string[] = [];
  let position = 0;
  for (const line of source.split(/(?<=\n)|(?<=\r)(?!\n)/u)) {
    const ending = line.match(/(?:\r\n|\r|\n)$/u)?.[0] ?? "";
    const content = line.slice(0, line.length - ending.length).replace(/[\t ]+$/u, "");
    parts.push(content);
    for (let index = 0; index < content.length; index++) offsets.push(position + index);
    if (ending !== "") {
      parts.push("\n");
      offsets.push(position + line.length - 1);
    }
    position += line.length;
  }
  return { text: parts.join(""), offsets };
}

function preserveEndings(previous: string, replacement: string): string {
  const endings = /\r\n|\r|\n/gu;
  const oldEndings = previous.match(endings) ?? [];
  const newEndings = replacement.match(endings) ?? [];
  let before = 0;
  let after = 0;
  const chunks: string[] = [];
  for (const operation of diffLines(previous.split(endings), replacement.split(endings))) {
    if (operation.type !== "delete") {
      const ending = newEndings[after];
      chunks.push(
        operation.line,
        ending === undefined ? "" : operation.type === "equal" ? (oldEndings[before] ?? ending) : ending,
      );
      after++;
    }
    if (operation.type !== "add") before++;
  }
  return chunks.join("");
}

function missHint(source: string, oldText: string, newText: string): string | undefined {
  if (newText !== "" && source.includes(newText)) return "newText is already present. The edit may have been applied.";
  const lines = source.split(/\r\n|\r|\n/u);
  const key = (line: string) => normalize(line).trim().replace(/\s+/gu, " ");
  const index = new Map<string, number[]>();
  for (const [lineNumber, line] of lines.entries()) {
    const normalized = key(line);
    if (normalized === "") continue;
    const entries = index.get(normalized);
    if (entries === undefined) index.set(normalized, [lineNumber]);
    else entries.push(lineNumber);
  }
  const votes = new Map<number, number>();
  for (const [offset, line] of oldText
    .split(/\r\n|\r|\n/u)
    .slice(0, 100)
    .entries()) {
    for (const candidate of (index.get(key(line)) ?? []).slice(0, 128)) {
      const start = Math.max(0, candidate - offset);
      votes.set(start, (votes.get(start) ?? 0) + 1);
    }
  }
  const best = [...votes.entries()].sort(([a, x], [b, y]) => y - x || a - b)[0]?.[0];
  if (best === undefined) return undefined;
  const start = Math.max(0, best - 2);
  return lines
    .slice(start, start + 12)
    .map((line, index) => `${start + index + 1}: ${line.slice(0, 200)}`)
    .join("\n");
}

export function applyTextReplacement(
  source: string,
  path: string,
  oldText: string,
  newText: string,
  all: boolean,
): { text: string; replacements: number } {
  const explicitEndings = oldText !== newText && oldText.replace(/\r/gu, "") === newText.replace(/\r/gu, "");
  const normalizedOld = normalize(oldText);
  const exact = find(source, oldText, all);
  let matches = exact.length > 0 ? exact : find(normalize(source), normalizedOld, all);
  if (matches.length === 0 && !explicitEndings) {
    const normalized = trimLines(normalize(source));
    matches = find(normalized.text, trimLines(normalizedOld).text, all, normalized.offsets);
  }
  if (matches.length === 0) {
    const hint = missHint(source, oldText, newText);
    throw new CodingToolError(
      "CODING_TOOL_EDIT_NOT_FOUND",
      `edit: oldText was not found in ${path}${hint === undefined ? "" : `\n${hint}`}`,
    );
  }
  if (matches.length > 1 && !all) {
    throw new CodingToolError("CODING_TOOL_EDIT_AMBIGUOUS", `edit: oldText occurs more than once in ${path}`);
  }
  const chunks: string[] = [];
  let previousEnd = 0;
  for (const { start, end } of matches) {
    chunks.push(
      source.slice(previousEnd, start),
      explicitEndings ? newText : preserveEndings(source.slice(start, end), newText),
    );
    previousEnd = end;
  }
  chunks.push(source.slice(previousEnd));
  return { text: chunks.join(""), replacements: matches.length };
}

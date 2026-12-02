import {
  extractActiveFileMention,
  FileMentionIndex,
  type ActiveFileMention,
  type FileMentionMatch,
} from "@sortedyuan/tui";
import type { MaybeCodeSlashCommandSuggestion } from "../slash-commands.js";

/**
 * Coordinates `@` workspace file mention search, frecency tracking, and inline completion
 * for `MaybeCodeTerminalView`.
 */
export class FileMentionController {
  private readonly index: FileMentionIndex;
  private activeMention: ActiveFileMention | undefined;

  constructor(workspace: string, initialFiles?: readonly string[]) {
    this.index = new FileMentionIndex({ workspace });
    if (initialFiles !== undefined) this.index.setFiles(initialFiles);
  }

  get active(): ActiveFileMention | undefined {
    return this.activeMention;
  }

  setFiles(paths: readonly string[]): void {
    this.index.setFiles(paths);
  }

  recordTextSelections(text: string): void {
    this.index.recordSelectionsFromText(text);
  }

  detect(value: string, cursorOffset: number): ActiveFileMention | undefined {
    this.activeMention = extractActiveFileMention(value, cursorOffset);
    return this.activeMention;
  }

  clear(): void {
    this.activeMention = undefined;
  }

  async suggestions(value: string, cursorOffset: number): Promise<readonly MaybeCodeSlashCommandSuggestion[]> {
    const mention = this.detect(value, cursorOffset);
    if (mention === undefined) return [];
    const matches = await this.index.searchWorkspace(mention.query, 10);
    return matches.map((match) => toMentionSuggestion(match, mention.rangeSuffix));
  }

  applyCompletion(
    currentValue: string,
    selectedValue: string,
  ): { readonly value: string; readonly cursorOffset: number } | undefined {
    const mention = this.activeMention;
    if (mention === undefined) return undefined;
    const inserted = `${selectedValue} `;
    const before = currentValue.slice(0, mention.start);
    const after = currentValue.slice(mention.end);
    const nextValue = `${before}${inserted}${after}`;
    this.index.recordSelection(selectedValue);
    this.activeMention = undefined;
    return { value: nextValue, cursorOffset: before.length + inserted.length };
  }
}

function toMentionSuggestion(match: FileMentionMatch, rangeSuffix: string): MaybeCodeSlashCommandSuggestion {
  const token = `@${match.path}${rangeSuffix}`;
  return {
    value: token,
    label: match.path,
    ...(match.frecency > 0 ? { description: "recent" } : {}),
  };
}

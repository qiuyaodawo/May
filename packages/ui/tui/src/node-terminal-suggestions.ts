import { clearLine, cursorTo, moveCursor } from "node:readline";
import { sanitizeTerminalText } from "./text.js";

/** @experimental */
export interface TerminalSuggestion {
  /** Full input value represented by the suggestion. */
  readonly value: string;
  readonly label?: string;
  readonly description?: string;
}

/** @experimental */
export type TerminalSuggestionProvider = (
  input: string,
) => readonly TerminalSuggestion[] | Promise<readonly TerminalSuggestion[]>;

export interface SuggestionHost {
  readonly interactive: boolean;
  readonly output: NodeJS.WritableStream & { readonly columns?: number };
  isClosed(): boolean;
  hasActivePrompt(): boolean;
  getLine(): string;
  getInputColumn(): number;
  replaceLine(value: string): void;
  onFatalError(error: unknown): void;
}

export class NodeTerminalSuggestions {
  private provider: TerminalSuggestionProvider | undefined;
  private active: readonly TerminalSuggestion[] = [];
  private activeInput: string | undefined;
  private renderedCount = 0;
  private version = 0;
  private readonly tasks = new Set<Promise<void>>();
  private readonly errors: unknown[] = [];

  constructor(private readonly host: SuggestionHost) {}

  get hasProvider(): boolean {
    return this.provider !== undefined;
  }

  beginQuestion(provider: TerminalSuggestionProvider | undefined): void {
    this.provider = provider;
    this.active = [];
    this.activeInput = undefined;
    this.renderedCount = 0;
    this.version += 1;
  }

  endQuestion(): void {
    this.version += 1;
    this.erase();
    this.provider = undefined;
    this.active = [];
    this.activeInput = undefined;
  }

  cancelPending(): void {
    this.version += 1;
    this.erase();
    this.active = [];
  }

  erase(): void {
    if (!this.host.interactive || this.renderedCount === 0) return;
    for (let index = 0; index < this.renderedCount; index++) {
      moveCursor(this.host.output, 0, 1);
      clearLine(this.host.output, 0);
      cursorTo(this.host.output, 0);
    }
    moveCursor(this.host.output, 0, -this.renderedCount);
    cursorTo(this.host.output, this.host.getInputColumn());
    this.renderedCount = 0;
  }

  draw(): void {
    if (!this.host.interactive || !this.host.hasActivePrompt() || this.active.length === 0) {
      return;
    }
    const suggestions = this.active.slice(0, 8);
    for (const suggestion of suggestions) {
      this.host.output.write(`\n${formatSuggestion(suggestion, this.host.output.columns)}`);
    }
    this.renderedCount = suggestions.length;
    moveCursor(this.host.output, 0, -this.renderedCount);
    cursorTo(this.host.output, this.host.getInputColumn());
  }

  complete(line: string): boolean {
    if (this.activeInput !== line) return false;
    const completion = commonSuggestionPrefix(line, this.active);
    if (completion === undefined || completion === line) return false;
    this.version += 1;
    this.erase();
    this.active = [];
    this.activeInput = undefined;
    this.host.replaceLine(completion);
    return true;
  }

  scheduleRefresh(): void {
    if (!this.host.isClosed()) this.own(this.refresh());
  }

  scheduleTabRefresh(shouldCompleteAfter: boolean, line: string): void {
    this.own(
      this.refresh().then(() => {
        if (shouldCompleteAfter && this.host.hasActivePrompt() && this.host.getLine() === line) {
          this.complete(line);
        }
      }),
    );
  }

  async close(): Promise<void> {
    await Promise.all([...this.tasks]);
    if (this.errors.length) {
      throw new AggregateError(this.errors, "Terminal suggestion processing failed");
    }
  }

  private own(task: Promise<void>): void {
    const pending = task.then(
      () => {
        this.tasks.delete(pending);
      },
      (error: unknown) => {
        this.tasks.delete(pending);
        this.errors.push(error);
        this.host.onFatalError(error);
      },
    );
    this.tasks.add(pending);
  }

  private replace(suggestions: readonly TerminalSuggestion[], inputValue: string): void {
    this.erase();
    this.active = suggestions;
    this.activeInput = inputValue;
    this.draw();
  }

  private async refresh(): Promise<void> {
    const provider = this.provider;
    if (this.host.isClosed() || !this.host.interactive || !this.host.hasActivePrompt() || provider === undefined) {
      return;
    }
    const line = this.host.getLine();
    const version = ++this.version;
    const suggestions = await provider(line);
    if (
      version !== this.version ||
      provider !== this.provider ||
      !this.host.hasActivePrompt() ||
      line !== this.host.getLine()
    ) {
      return;
    }
    this.replace(suggestions, line);
  }
}

function commonSuggestionPrefix(input: string, suggestions: readonly TerminalSuggestion[]): string | undefined {
  const values = suggestions.map((suggestion) => suggestion.value).filter((value) => value.startsWith(input));
  const first = values[0];
  if (first === undefined) return undefined;
  let length = first.length;
  for (const value of values.slice(1)) {
    length = Math.min(length, value.length);
    let index = input.length;
    while (index < length && first[index] === value[index]) index += 1;
    length = index;
  }
  return first.slice(0, length);
}

function formatSuggestion(suggestion: TerminalSuggestion, columns: number | undefined): string {
  const label = singleLine(suggestion.label ?? suggestion.value);
  const description = suggestion.description === undefined ? "" : `  ${singleLine(suggestion.description)}`;
  const value = `  ${label}${description}`;
  const limit = columns === undefined ? 120 : Math.max(20, columns - 1);
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

function singleLine(value: string): string {
  return sanitizeTerminalText(value).replace(/\s+/gu, " ").trim();
}

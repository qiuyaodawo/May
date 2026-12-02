import type { Tool } from "@sortedyuan/may/core";
import { z } from "zod";

const question = z
  .object({
    id: z.string().trim().min(1),
    text: z.string().trim().min(1),
    options: z.array(z.string().trim().min(1)).min(1).max(16).optional(),
    multiple: z.boolean().optional(),
    allowFreeText: z.boolean().optional(),
  })
  .strict();
const input = z.object({ questions: z.array(question).min(1).max(8) }).strict();

/** @experimental */
export interface ToolQuestion {
  readonly id: string;
  readonly text: string;
  readonly options?: readonly string[] | undefined;
  readonly multiple?: boolean | undefined;
  readonly allowFreeText?: boolean | undefined;
}

/** @experimental */
export interface ToolQuestionAnswer {
  readonly id: string;
  readonly selected?: readonly string[];
  readonly text?: string;
}

/** @experimental */
export interface QuestionToolOptions {
  ask(questions: readonly ToolQuestion[], signal: AbortSignal): Promise<readonly ToolQuestionAnswer[]>;
}

/** @experimental */
export function createQuestionTool(
  options: QuestionToolOptions,
): Tool<{ readonly questions: readonly ToolQuestion[] }, readonly ToolQuestionAnswer[]> {
  return {
    name: "question",
    description: "Ask the user to choose options or provide a free-text answer.",
    inputSchema: z.toJSONSchema(input),
    parse(value) {
      const parsed = input.parse(value);
      if (new Set(parsed.questions.map(({ id }) => id)).size !== parsed.questions.length) {
        throw new TypeError("Question ids must be unique");
      }
      for (const entry of parsed.questions) {
        if (entry.options === undefined && (entry.multiple === true || entry.allowFreeText === false)) {
          throw new TypeError(`Question ${entry.id} needs options`);
        }
        if (entry.options !== undefined && new Set(entry.options).size !== entry.options.length) {
          throw new TypeError(`Options for ${entry.id} must be unique`);
        }
      }
      return parsed;
    },
    async execute({ questions }, context) {
      context.signal.throwIfAborted();
      const answers = await options.ask(questions, context.signal);
      context.signal.throwIfAborted();
      const byId = new Map(answers.map((answer) => [answer.id, answer]));
      if (answers.length !== questions.length || byId.size !== answers.length) {
        throw new TypeError("Expected one answer per question");
      }
      return questions.map((entry) => {
        const answer = byId.get(entry.id);
        if (answer === undefined) throw new TypeError(`Missing answer to ${entry.id}`);
        const selected = answer.selected ?? [];
        if (answer.text !== undefined) {
          if (entry.allowFreeText === false || selected.length !== 0 || answer.text.trim() === "") {
            throw new TypeError(`Invalid free-text answer to ${entry.id}`);
          }
        } else if (
          selected.length === 0 ||
          (entry.multiple !== true && selected.length !== 1) ||
          new Set(selected).size !== selected.length ||
          selected.some((value) => !entry.options?.includes(value))
        ) {
          throw new TypeError(`Invalid selections for ${entry.id}`);
        }
        return answer;
      });
    },
  };
}

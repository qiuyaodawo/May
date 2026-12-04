import { defineTool, type JsonSchema, type Tool, type ToolSchema } from "@sortedyuan/may/core";
import { goalText } from "./state.js";
import type { GoalState } from "./types.js";

type GoalReportStatus = "active" | "completed" | "blocked";

interface GoalToolAccess {
  getGoal(): GoalState | undefined;
  report(status: GoalReportStatus, evidence: string): Promise<GoalState>;
}

const goalReadSchema: ToolSchema<unknown, unknown> = {
  "~standard": {
    vendor: "may",
    version: 1,
    validate: (value) => ({ value }),
    jsonSchema: {
      input: () => readInput,
      output: () => readInput,
    },
  },
};

const readInput: JsonSchema = { type: "object", properties: {}, additionalProperties: false };

const reportInput: JsonSchema = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["active", "completed", "blocked"] },
    evidence: { type: "string" },
  },
  required: ["status", "evidence"],
  additionalProperties: false,
};

const goalReportSchema: ToolSchema<unknown, unknown> = {
  "~standard": {
    vendor: "may",
    version: 1,
    validate(input) {
      const result = validateReport(input);
      return "error" in result ? { issues: [{ message: result.error }] } : { value: result };
    },
    jsonSchema: {
      input: () => reportInput,
      output: () => reportInput,
    },
  },
};

function validateReport(input: unknown) {
  if (typeof input !== "object" || input === null) return { error: "Expected a goal report" } as const;
  const report = input as Record<string, unknown>;
  const status = report.status;
  if (
    (status !== "active" && status !== "completed" && status !== "blocked") ||
    Object.keys(report).some((key) => key !== "status" && key !== "evidence")
  ) {
    return { error: "Invalid goal report" } as const;
  }
  return { status, evidence: report.evidence } as const;
}

export function createTools(goal: GoalToolAccess): readonly Tool[] {
  return [
    defineTool({
      name: "get_goal",
      description: "Read the active goal, progress and remaining budget.",
      workspaceEffect: "read",
      schema: goalReadSchema,
      async execute() {
        return modelGoal(goal.getGoal());
      },
    }),
    defineTool({
      name: "update_goal",
      description:
        "Report progress, completion with evidence, or a blocker requiring user input. Only the host can resume or cancel a goal or change its budget.",
      workspaceEffect: "read",
      schema: goalReportSchema,
      async execute(input, context) {
        context.signal.throwIfAborted();
        const result = validateReport(input);
        if ("error" in result) throw new TypeError(result.error);
        return modelGoal(await goal.report(result.status, goalText(result.evidence, "evidence")));
      },
    }),
  ];
}

function modelGoal(state: GoalState | undefined): Omit<GoalState, "calls" | "runIds"> | undefined {
  if (state === undefined) return undefined;
  const { calls: _calls, runIds: _runIds, ...summary } = state;
  return summary;
}

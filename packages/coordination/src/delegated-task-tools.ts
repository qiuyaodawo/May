import { createHash } from "node:crypto";
import type { Tool } from "@sortedyuan/may/core";
import type { TaskExecutionContext } from "./types.js";

/** @experimental */
export function createDelegatedTaskTools(context: TaskExecutionContext): readonly Tool[] {
  function parse(value: unknown, steering: boolean): { taskId: string; input?: string } {
    if (
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      Object.keys(value).some((key) => key !== "taskId" && !(steering && key === "input"))
    ) {
      throw new TypeError("Expected taskId and, for steering, input");
    }
    const { taskId, input } = value as { taskId?: unknown; input?: unknown };
    if (typeof taskId !== "string" || taskId.trim() === "") throw new TypeError("Expected a nonempty taskId");
    if (!steering) return { taskId };
    if (typeof input !== "string" || input.trim() === "") throw new TypeError("Expected nonempty steering input");
    return { taskId, input };
  }

  return [
    {
      name: "check_delegated_task",
      workspaceEffect: "read",
      description: "Inspect the state and any result of a direct delegated child task.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["taskId"],
        properties: { taskId: { type: "string" } },
      },
      parse: (value) => parse(value, false),
      async execute(value, call) {
        call.signal.throwIfAborted();
        if (context.checkDelegatedTask === undefined) throw new Error("Checking delegated tasks is unavailable");
        return context.checkDelegatedTask(parse(value, false).taskId);
      },
    },
    {
      name: "steer_delegated_task",
      workspaceEffect: "read",
      description: "Queue guidance for a running direct child at its next agent step, subject to host authorization.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["taskId", "input"],
        properties: { taskId: { type: "string" }, input: { type: "string" } },
      },
      parse: (value) => parse(value, true),
      async execute(value, call) {
        call.signal.throwIfAborted();
        if (context.steerDelegatedTask === undefined) throw new Error("Steering delegated tasks is unavailable");
        const { taskId, input } = parse(value, true);
        if (input === undefined) throw new TypeError("Expected steering input");
        const commandId = `steer-${createHash("sha256").update(call.idempotencyKey).digest("hex")}`;
        return context.steerDelegatedTask(commandId, taskId, input);
      },
    },
  ];
}

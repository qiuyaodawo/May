import type { Tool } from "@sortedyuan/may/core";
import type { SessionEvent } from "@sortedyuan/may/session";

function parseSubmission(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => key !== "summary" && key !== "partial") ||
    !("summary" in value) ||
    typeof value.summary !== "string" ||
    !value.summary.trim() ||
    value.summary.length > 4096 ||
    ("partial" in value && typeof value.partial !== "boolean")
  )
    throw new TypeError("Expected a 1–4096 character summary and an optional partial flag");
  return { summary: value.summary, partial: !("partial" in value) || value.partial !== false };
}

export function submitResultTool(yielded: () => void): Tool {
  let submitted = false;
  return {
    name: "submit_result",
    workspaceEffect: "read",
    description:
      "End this stage after the current step. Report the evidence, artifacts and remaining work. Set partial=true (default) if the parent can request another stage, false for a final result. Call alone.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["summary"],
      properties: { summary: { type: "string", minLength: 1, maxLength: 4096 }, partial: { type: "boolean" } },
    },
    parse: parseSubmission,
    async execute(input, call) {
      call.signal.throwIfAborted();
      const result = parseSubmission(input);
      if (submitted) throw new Error("Stage result already submitted");
      submitted = true;
      yielded();
      return result;
    },
  };
}

/** Called only after the Session shows a unique safe yield for this Run. */
export function submittedStage(events: readonly SessionEvent[], runId: string) {
  for (const event of events) {
    if (event.type === "tool.completed" && event.runId === runId && event.call.name === "submit_result")
      return parseSubmission(event.output);
  }
  return undefined;
}

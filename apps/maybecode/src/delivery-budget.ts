import {
  hasPendingServerToolInteraction,
  userMessage,
  type Message,
  type ModelRequest,
  type RunBudgetProgress,
} from "@sortedyuan/may/core";

// Reference only exact copies still present in this model request. Session storage
// and the prefix up to the first occurrence remain unchanged.
function compactRepeats(messages: readonly Message[]): readonly Message[] {
  const seen = new Map<string, string>();
  let result: Message[] | undefined;
  for (const [index, message] of messages.entries()) {
    if (
      message.role !== "tool" ||
      message.isError ||
      message.content.some((part) => part.type !== "text" && part.type !== "json")
    )
      continue;
    const key = JSON.stringify([message.name, message.content]);
    if (key.length < 4096) continue;
    const first = seen.get(key);
    if (first === undefined) {
      seen.set(key, message.toolCallId);
      continue;
    }
    result ??= messages.slice();
    result[index] = {
      ...message,
      content: [{ type: "text", text: `[Identical result to tool call ${JSON.stringify(first)} above.]` }],
    };
  }
  return result ?? messages;
}

export function inDeliveryWindow(progress: RunBudgetProgress | undefined): boolean {
  return progress?.finalizing === true && (progress.used.steps > 1 || lastRequest(progress));
}

export function lastRequest(progress: RunBudgetProgress): boolean {
  return progress.remaining.steps === 0 || progress.remaining.modelCalls === 0;
}

export function withRunProgress(request: ModelRequest, progress: RunBudgetProgress | undefined): ModelRequest {
  if (!progress || hasPendingServerToolInteraction(request.messages)) return request;
  const { used, remaining, finalizing } = progress;
  // Keep the original user input, especially media and structured input, intact.
  if (used.steps === 1 && !finalizing && Object.keys(remaining).every((key) => key === "steps")) return request;
  const remainingSteps = Math.min(remaining.steps ?? Infinity, remaining.modelCalls ?? Infinity);
  // Keep status and cancellation available for work already in flight.
  const tools =
    remaining.toolCalls === 0 || lastRequest(progress)
      ? []
      : inDeliveryWindow(progress)
        ? request.tools.filter((tool) => tool.name !== "delegate_tasks" && tool.name !== "continue_delegated_task")
        : request.tools;
  const notice = [
    "[Host Run budget. Remaining after reserving this request]",
    Object.entries(remaining)
      .map(([key, value]) => `${key}=${value}`)
      .join(" "),
    `Used: modelCalls=${used.modelCalls} toolCalls=${used.toolCalls} tokens=${used.usageComplete ? used.totalTokens : "unknown"} USD=${used.costComplete ? used.costUsd : "unknown"}`,
    ...(finalizing
      ? [
          "Delivery window: stop exploring. Do not start new workers or long jobs. Save the best verified work in the requested locations, check it and report any gaps.",
          ...(remainingSteps === 1
            ? ["Finish writing and checking now. Reserve the next request for your final answer."]
            : []),
          ...(remainingSteps === 0
            ? [
                "This is the last model request. Return your final answer now. Calling tools will exhaust the Run without a follow-up.",
              ]
            : []),
          ...(remaining.toolCalls === 0 ? ["No tool calls remain."] : []),
        ]
      : []),
  ];
  const messages = compactRepeats(request.messages);
  const last = messages.at(-1);
  const text = notice.join("\n");
  if (last?.role === "tool") {
    return {
      ...request,
      tools,
      messages: [
        ...messages.slice(0, -1),
        { ...last, content: [...last.content, { type: "text", text: "\n" + text }] },
      ],
    };
  }
  if (!finalizing && used.steps > 1) return { ...request, messages, tools };
  return { ...request, tools, messages: [...messages, { ...userMessage(text), hostInstructionDelta: true }] };
}

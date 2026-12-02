import {
  hasPendingServerToolInteraction,
  textContent,
  userMessage,
  type Context,
  type Message,
  type Model,
} from "@sortedyuan/may/core";

export async function askMaybeCodeAside(
  context: Context | undefined,
  model: Model | undefined,
  question: string,
  signal: AbortSignal,
): Promise<string> {
  if (!question.trim()) throw new Error("Provide a question for /btw");
  if (!model || !context) throw new Error("Choose a model before using /btw");
  const { instructions, messages, metadata } = await context.snapshot({ signal });
  if (hasPendingServerToolInteraction(messages)) {
    throw new Error("Wait for the active server tool interaction before asking /btw");
  }
  const prefix: Message[] = instructions ? [{ role: "system", content: textContent(instructions) }] : [];
  const request = {
    messages: [
      ...prefix,
      ...messages,
      userMessage(`Answer this side question concisely without using tools.\n\n${question}`),
    ],
    tools: [],
    ...(metadata === undefined ? {} : { metadata }),
  };
  const options = { signal };
  await model.preflight?.(request, options);
  let answer: string | undefined;
  let streamed = "";
  for await (const event of model.stream(request, options)) {
    signal.throwIfAborted();
    if (event.type === "server_tool.updated") throw new Error("/btw requires a model without server tools");
    if (event.type === "text.delta") streamed += event.delta;
    if (event.type === "response.completed") {
      if (event.message.serverToolCalls?.length) throw new Error("/btw requires a model without server tools");
      answer = event.message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("") || streamed;
    }
  }
  signal.throwIfAborted();
  if (!answer?.trim()) throw new Error("The model returned no text for /btw");
  return answer;
}

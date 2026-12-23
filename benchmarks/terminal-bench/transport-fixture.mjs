import { fixtureName } from "./profiles.mjs";

// Deterministic Responses transport for exercising ACP and tools without inference.
// Results of this path are transport checks only.
export function scripted(calls) {
  let index = 0;
  return function reply(input, response) {
    if (!input) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ models: [{ slug: fixtureName }] }));
      return;
    }
    const call = calls[index++];
    let output;
    if (call) {
      output = {
        type: "function_call",
        call_id: "call_" + index,
        name: call.name,
        arguments: JSON.stringify(call.input),
      };
    } else {
      output = { type: "message", role: "assistant", content: [{ type: "output_text", text: "Transport completed." }] };
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      "data: " +
        JSON.stringify({
          type: "response.completed",
          response: {
            status: "completed",
            output: [output],
            usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 },
          },
        }) +
        "\n\n",
    );
  };
}

import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

export async function startService(t) {
  const state = {
    catalogs: 0,
    requests: [],
    efforts: ["low", "high"],
    catalogStatus: 200,
    responseValue: "JSON echo",
    toolCalls: 0,
    capabilityFields: {},
  };
  const server = createServer(async (incoming, outgoing) => {
    if (incoming.method === "GET" && incoming.url.startsWith("/v1/models?")) {
      state.catalogs += 1;
      await delay(10);
      outgoing.writeHead(state.catalogStatus, { "content-type": "application/json" });
      outgoing.end(
        JSON.stringify({
          models: [
            {
              slug: "local-echo",
              pricing: state.pricing,
              supported_reasoning_levels: state.efforts,
              default_reasoning_level: state.efforts[0],
            },
          ],
        }),
      );
      return;
    }
    if (incoming.method === "GET" && incoming.url === "/v1/capabilities") {
      outgoing.writeHead(200, { "content-type": "application/json" });
      outgoing.end(JSON.stringify(state.capabilityFields));
      return;
    }
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    state.requests.push(body);
    if (incoming.url === "/v1/responses/compact") {
      outgoing.writeHead(200, { "content-type": "application/json" });
      outgoing.end(
        JSON.stringify({
          object: "response.compaction",
          output: [
            {
              type: "compaction",
              id: "local-compaction",
              encrypted_content: Buffer.from(JSON.stringify(body.input)).toString("base64"),
            },
          ],
          usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 },
        }),
      );
      return;
    }
    const content = JSON.stringify({ value: state.responseValue });
    outgoing.writeHead(200, { "content-type": "text/event-stream" });
    if (incoming.url === "/v1/responses") {
      outgoing.write(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: content })}\n\n`);
      outgoing.end(
        `data: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: content }] }], usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 } } })}\n\n`,
      );
    } else {
      const delta =
        state.toolCalls === 0
          ? { content }
          : {
              tool_calls: Array.from({ length: state.toolCalls }, (_, index) => ({
                index,
                id: `call-${index}`,
                type: "function",
                function: { name: "echo", arguments: JSON.stringify({ value: state.responseValue }) },
              })),
            };
      outgoing.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
      outgoing.write(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: state.toolCalls === 0 ? "stop" : "tool_calls" }], usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } })}\n\n`,
      );
      outgoing.end("data: [DONE]\n\n");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  );
  return { ...state, state, baseURL: `http://127.0.0.1:${server.address().port}/v1` };
}

export function selection(baseURL, additions = {}) {
  return {
    profile: "local",
    provider: "local",
    adapter: "openai-chat-completions",
    model: "local-echo",
    providerConfig: { adapter: "openai-chat-completions", apiKey: "local-service-credential", baseURL },
    options: {},
    ...additions,
  };
}
export async function collect(iterable) {
  const output = [];
  for await (const event of iterable) output.push(event);
  return output;
}
export const streamOptions = () => ({ signal: new AbortController().signal });

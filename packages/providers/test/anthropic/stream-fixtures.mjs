export async function collect(iterable) {
  const values = [];
  for await (const value of iterable) values.push(value);
  return values;
}

export function sseResponse(events, chunkSize = Infinity) {
  const source = events
    .map(
      ({ event, data }) =>
        `event: ${event ?? data.type}\n` + `data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`,
    )
    .join("");
  const bytes = new TextEncoder().encode(source);

  return new Response(
    new ReadableStream({
      start(controller) {
        const size = Number.isFinite(chunkSize) ? chunkSize : bytes.length;
        for (let offset = 0; offset < bytes.length; offset += size) {
          controller.enqueue(bytes.slice(offset, offset + size));
        }
        controller.close();
      },
    }),
    { status: 200 },
  );
}

export function simpleResponse(text = "done", stopReason = "end_turn") {
  return sseResponse([
    {
      data: {
        type: "message_start",
        message: {
          id: "msg_simple",
          content: [],
          usage: { input_tokens: 2, output_tokens: 1 },
        },
      },
    },
    {
      data: {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      },
    },
    {
      data: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      },
    },
    { data: { type: "content_block_stop", index: 0 } },
    {
      data: {
        type: "message_delta",
        delta: { stop_reason: stopReason },
        usage: { output_tokens: 3 },
      },
    },
    { data: { type: "message_stop" } },
  ]);
}

export function request(
  messages = [
    {
      role: "user",
      content: [{ type: "text", text: "hello" }],
    },
  ],
  tools = [],
) {
  return { messages, tools };
}

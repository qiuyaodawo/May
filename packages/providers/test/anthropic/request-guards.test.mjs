import assert from "node:assert/strict";
import test from "node:test";
import { ANTHROPIC_MODEL_STATE_TYPE, AnthropicModel, AnthropicProtocolError } from "../../dist/anthropic/index.js";
import { collect, request, simpleResponse } from "./stream-fixtures.mjs";

test("rejects malformed Anthropic model state before sending a request", async () => {
  let fetched = false;
  const model = new AnthropicModel({
    apiKey: "test-key",
    model: "test-model",
    async fetch() {
      fetched = true;
      return simpleResponse();
    },
  });
  await assert.rejects(
    collect(
      model.stream(
        request([
          {
            role: "assistant",
            content: [],
            modelState: { type: ANTHROPIC_MODEL_STATE_TYPE, data: null },
          },
          {
            role: "user",
            content: [{ type: "text", text: "continue" }],
          },
        ]),
        { signal: new AbortController().signal },
      ),
    ),
    AnthropicProtocolError,
  );
  assert.equal(fetched, false);
});

test("passes AbortSignal to fetch and propagates cancellation", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled");
  let capturedSignal;
  const model = new AnthropicModel({
    apiKey: "test-key",
    model: "test-model",
    async fetch(_url, init) {
      capturedSignal = init.signal;
      throw init.signal.reason;
    },
  });
  controller.abort(reason);

  await assert.rejects(collect(model.stream(request(), { signal: controller.signal })), (error) => error === reason);
  assert.equal(capturedSignal, controller.signal);
});

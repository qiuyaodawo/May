import type { Model, ModelEvent, ModelRequest, ModelStreamOptions, ModelContextCompactor } from "@sortedyuan/may/core";
import { ResponsesClient, type OpenAIResponsesModelOptions } from "../internal/responses/client.js";
export type { OpenAIResponsesModelOptions } from "../internal/responses/client.js";

/** @experimental */
export class OpenAIResponsesModel implements Model {
  readonly supportsRequestRecording = true;
  readonly contextCompactor: ModelContextCompactor;

  private readonly client: ResponsesClient;
  constructor(options: OpenAIResponsesModelOptions) {
    this.client = new ResponsesClient(options, "openai-responses");
    this.contextCompactor = {
      name: "openai-responses-compact",
      compact: (snapshot, compactOptions) =>
        this.client.compact(snapshot, compactOptions.signal, compactOptions.recordRequest),
    };
  }
  stream(request: ModelRequest, options: ModelStreamOptions): AsyncIterable<ModelEvent> {
    return this.client.stream(request, options);
  }
}

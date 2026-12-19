import type { Model, ModelEvent, ModelRequest, ModelStreamOptions } from "@sortedyuan/may/core";
import { MessagesClient, type AnthropicModelOptions } from "../internal/messages/client.js";
export type { AnthropicModelOptions, AnthropicPromptCachingOptions } from "../internal/messages/client.js";

/** @experimental */
export class AnthropicModel implements Model {
  readonly supportsRequestRecording = true;
  private readonly client: MessagesClient;
  constructor(options: AnthropicModelOptions) {
    this.client = new MessagesClient(options, "anthropic-messages");
  }
  stream(request: ModelRequest, options: ModelStreamOptions): AsyncIterable<ModelEvent> {
    return this.client.stream(request, options);
  }
}

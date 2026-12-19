import {
  omitUndefined,
  type Model,
  type ModelEvent,
  type ModelRequest,
  type ModelStreamOptions,
} from "@sortedyuan/may/core";
import { ResponsesClient } from "../internal/responses/client.js";
import { MessagesClient } from "../internal/messages/client.js";

import { OpenAICompatibleChatModel } from "../openai-compatible/index.js";
import type { WebSearchOptions } from "../web-search.js";

/**
 * Provider/model metadata determines concrete supported values.
 * @experimental
 */
export type DeepSeekReasoningEffort = string;

/** @experimental */
export interface DeepSeekModelOptions {
  webSearch?: false | WebSearchOptions;
  apiKey: string;
  model: string;
  baseURL?: string;
  thinking?: "enabled" | "disabled";
  reasoningEffort?: DeepSeekReasoningEffort;
  maxTokens?: number;
  fetch?: typeof globalThis.fetch;
}

/** @experimental */
export class DeepSeekModel extends OpenAICompatibleChatModel {
  constructor(options: DeepSeekModelOptions) {
    const { thinking, maxTokens, ...shared } = options;
    super(omitUndefined({ ...shared, maxOutputTokens: maxTokens }), {
      provider: "DeepSeek",
      adapter: "deepseek-chat",
      errorCodePrefix: "DEEPSEEK",
      defaultBaseURL: "https://api.deepseek.com",
      maxTokensField: "max_tokens",
      streamUsage: true,
      includeToolName: false,
      requireDone: false,
      supportsResponseFormat: true,
      jsonOnly: true,
      toolImages: true,
      ...(thinking === undefined
        ? {}
        : {
            extendRequest: (body) => {
              body.thinking = { type: thinking };
            },
          }),
    });
  }
}

/** @experimental */
export interface DeepSeekResponsesModelOptions {
  apiKey: string;
  model: string;
  baseURL?: string;
  maxOutputTokens?: number;
  reasoningEffort?: DeepSeekReasoningEffort;
  fetch?: typeof globalThis.fetch;
}

/** @experimental */
export class DeepSeekResponsesModel implements Model {
  readonly supportsRequestRecording = true;
  private readonly client: ResponsesClient;
  constructor(options: DeepSeekResponsesModelOptions) {
    const { apiKey, model, baseURL, maxOutputTokens, reasoningEffort, fetch } = options;
    this.client = new ResponsesClient(
      omitUndefined({ apiKey, model, baseURL, maxOutputTokens, reasoningEffort, fetch }),
      "deepseek-responses",
    );
  }
  stream(request: ModelRequest, options: ModelStreamOptions): AsyncIterable<ModelEvent> {
    return this.client.stream(request, options);
  }
}

/** @experimental */
export interface DeepSeekMessagesModelOptions extends Omit<DeepSeekModelOptions, "webSearch"> {
  apiVersion?: string;
}

/** @experimental */
export class DeepSeekMessagesModel implements Model {
  readonly supportsRequestRecording = true;
  private readonly client: MessagesClient;
  constructor(options: DeepSeekMessagesModelOptions) {
    const { apiKey, model, baseURL, maxTokens, reasoningEffort, apiVersion, thinking, fetch } = options;
    this.client = new MessagesClient(
      omitUndefined({ apiKey, model, baseURL, maxTokens, reasoningEffort, apiVersion, fetch }),
      "deepseek-messages",
      thinking,
    );
  }
  stream(request: ModelRequest, options: ModelStreamOptions): AsyncIterable<ModelEvent> {
    return this.client.stream(request, options);
  }
}

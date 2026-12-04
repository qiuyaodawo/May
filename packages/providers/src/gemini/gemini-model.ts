import {
  assertModelResponseFormat,
  executeRecordedRequest,
  omitUndefined,
  requestEndpoint,
  type Model,
  type ModelEvent,
  type ModelRequest,
  type ModelStreamOptions,
} from "@sortedyuan/may/core";
import { normalizeBaseURL, parseProviderHttpError } from "../http.js";
import {
  assertServerToolOrigin,
  serverToolOrigin,
  validateWebSearch,
  webSearchRequest,
  type WebSearchOptions,
} from "../web-search.js";
import { toGeminiRequestParts } from "./convert.js";
import { GeminiApiError, GeminiProtocolError } from "./errors.js";
import type { GeminiGenerateContentRequest } from "./protocol.js";
import { streamGemini } from "./stream.js";

/** @experimental */
export interface GeminiModelOptions {
  webSearch?: false | WebSearchOptions;
  apiKey: string;
  model: string;
  baseURL?: string;
  maxOutputTokens?: number;
  reasoningEffort?: string;
  thinkingBudget?: number;
  includeThoughts?: boolean;
  fetch?: typeof globalThis.fetch;
}

/** @experimental */
export class GeminiModel implements Model {
  readonly supportsRequestRecording = true;
  private readonly baseURL: string;
  private readonly fetchImplementation: typeof globalThis.fetch;
  private readonly options: GeminiModelOptions;
  private readonly webSearch: false | WebSearchOptions | undefined;

  constructor(options: GeminiModelOptions) {
    if (typeof options.apiKey !== "string" || options.apiKey.trim() === "")
      throw new TypeError("apiKey must not be empty");
    if (typeof options.model !== "string" || options.model.trim() === "")
      throw new TypeError("model must not be empty");
    if (
      options.maxOutputTokens !== undefined &&
      (!Number.isSafeInteger(options.maxOutputTokens) || options.maxOutputTokens < 1)
    )
      throw new RangeError("maxOutputTokens must be a positive safe integer");
    if (
      options.thinkingBudget !== undefined &&
      (!Number.isSafeInteger(options.thinkingBudget) || options.thinkingBudget < -1)
    )
      throw new RangeError("thinkingBudget must be an integer greater than or equal to -1");
    if (
      options.reasoningEffort !== undefined &&
      (typeof options.reasoningEffort !== "string" || options.reasoningEffort.trim() === "")
    )
      throw new TypeError("reasoningEffort must not be empty");
    if (options.reasoningEffort !== undefined && options.thinkingBudget !== undefined)
      throw new TypeError("reasoningEffort and thinkingBudget are mutually exclusive");
    if (options.includeThoughts !== undefined && typeof options.includeThoughts !== "boolean")
      throw new TypeError("includeThoughts must be a boolean");
    this.options = { ...options };
    this.webSearch = validateWebSearch("google-gemini", options.webSearch);
    this.baseURL = normalizeBaseURL(options.baseURL ?? "https://generativelanguage.googleapis.com/v1beta");
    this.fetchImplementation = options.fetch ?? globalThis.fetch;
  }

  async *stream(request: ModelRequest, options: ModelStreamOptions): AsyncIterable<ModelEvent> {
    assertModelResponseFormat(request);
    const search = this.webSearch ? webSearchRequest("google-gemini", this.webSearch) : undefined;
    const origin = serverToolOrigin("google-gemini", this.options.model, this.baseURL, search);
    assertServerToolOrigin(request, origin);
    const body: GeminiGenerateContentRequest = toGeminiRequestParts(request.messages);
    if (body.contents.length === 0) throw new GeminiProtocolError("Gemini requires non-empty contents");
    if (request.tools.length > 0)
      body.tools = [
        {
          functionDeclarations: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parametersJsonSchema: tool.inputSchema,
          })),
        },
      ];
    if (search !== undefined) {
      body.tools = [...(body.tools ?? []), search as { googleSearch: Record<string, unknown> }];
      body.toolConfig = { includeServerSideToolInvocations: true };
    }
    const config: NonNullable<GeminiGenerateContentRequest["generationConfig"]> = {};
    if (this.options.maxOutputTokens !== undefined) config.maxOutputTokens = this.options.maxOutputTokens;
    if (
      this.options.reasoningEffort !== undefined ||
      this.options.thinkingBudget !== undefined ||
      this.options.includeThoughts !== undefined
    ) {
      config.thinkingConfig = omitUndefined({
        thinkingLevel: this.options.reasoningEffort,
        thinkingBudget: this.options.thinkingBudget,
        includeThoughts: this.options.includeThoughts,
      });
    }
    if (request.responseFormat !== undefined) {
      config.responseMimeType = "application/json";
      if (request.responseFormat.type === "jsonSchema") config.responseJsonSchema = request.responseFormat.schema;
    }
    if (Object.keys(config).length > 0) body.generationConfig = config;
    const model = this.options.model.replace(/^models\//u, "");
    const endpoint = `${this.baseURL}/models/${encodeURIComponent(model)}:streamGenerateContent`;
    const execute = async function* (this: GeminiModel, encoded: string): AsyncIterable<ModelEvent> {
      const response = await this.fetchImplementation(`${endpoint}?alt=sse`, {
        method: "POST",
        headers: {
          "x-goog-api-key": this.options.apiKey,
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: encoded,
        signal: options.signal,
      });
      if (!response.ok) {
        const { status, text, retryAfterMs } = await parseProviderHttpError(response, "Google Gemini");
        throw new GeminiApiError(status, text, retryAfterMs);
      }
      yield* streamGemini(response, request, options.signal, origin);
    };
    yield* executeRecordedRequest(
      {
        version: 1,
        adapter: "gemini",
        purpose: "generation",
        endpoint: requestEndpoint(endpoint),
        request,
        body,
        protocol: { model, alt: "sse" },
      },
      options.recordRequest,
      options.signal,
      execute.bind(this),
    );
  }
}

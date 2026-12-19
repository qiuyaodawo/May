import {
  ModelProtocolError,
  ModelResponseValidationError,
  assertModelResponseFormat,
  omitUndefined,
  type Model,
  type ModelContextCompactor,
  type ModelLimits,
  type ModelEvent,
  type ModelRequest,
  type ModelResponseFormat,
  type ModelStreamOptions,
} from "@sortedyuan/may/core";
import { createModelCapabilityResolver, type ModelCapabilities, type ModelCapabilityResolver } from "./capabilities.js";
import {
  ModelRequestValidationError,
  validateModelRequest,
  validateStructuredModelResponse,
  type ModelRequestValidationOptions,
  type ModelRequestValidationResult,
} from "./validation.js";
import type { ProviderModelSelection } from "./types.js";
import { DEFAULT_MESSAGES_MAX_TOKENS } from "./options.js";
import { lookupModelCatalogEntry } from "./model-catalog.js";
import { selectionWebSearch } from "./web-search.js";

/** @experimental */
export interface CapabilityValidatedModelOptions extends ModelRequestValidationOptions {
  readonly resolver?: ModelCapabilityResolver;
}
/** @experimental */
export class CapabilityValidatedModel implements Model {
  readonly contextCompactor?: ModelContextCompactor;
  private readonly resolver: ModelCapabilityResolver;
  private capabilities: ModelCapabilities | undefined;
  private validation: ModelRequestValidationResult | undefined;
  private readonly selection: ProviderModelSelection;
  private readonly responseFormat: ModelResponseFormat | undefined;
  private readonly unknownPolicy: NonNullable<ModelRequestValidationOptions["unknownPolicy"]>;

  get tokenPrices(): Model["tokenPrices"] {
    return (
      this.model.tokenPrices ??
      this.capabilities?.tokenPrices ??
      lookupModelCatalogEntry(this.selection.adapter, this.selection.model)?.pricing
    );
  }
  constructor(
    private readonly model: Model,
    selection: ProviderModelSelection,
    private readonly options: CapabilityValidatedModelOptions = {},
  ) {
    this.resolver = options.resolver ?? createModelCapabilityResolver();
    this.selection = structuredClone(selection);
    const responseFormat = selection.options.responseFormat;
    if (responseFormat !== undefined) {
      if (
        typeof responseFormat !== "object" ||
        responseFormat === null ||
        !("type" in responseFormat) ||
        (responseFormat.type !== "json" && responseFormat.type !== "jsonSchema")
      ) {
        throw new TypeError("options.responseFormat must be a JSON or JSON Schema response format");
      }
      this.responseFormat = structuredClone(responseFormat) as ModelResponseFormat;
      assertModelResponseFormat({ messages: [], tools: [], responseFormat: this.responseFormat });
    }
    const unknownPolicy = options.unknownPolicy ?? selection.options.unknownCapabilityPolicy ?? "allow";
    if (unknownPolicy !== "allow" && unknownPolicy !== "require-known")
      throw new TypeError("unknownCapabilityPolicy must be allow or require-known");
    this.unknownPolicy = unknownPolicy;
    const compactor = model.contextCompactor;
    if (compactor !== undefined)
      this.contextCompactor = {
        name: compactor.name,
        compact: async (snapshot, compactOptions) => {
          compactOptions.signal?.throwIfAborted();
          const capabilities = await this.getModelCapabilities();
          compactOptions.signal?.throwIfAborted();
          const capability = capabilities.fields?.contextCompaction;
          if (
            capability?.status === "unsupported" ||
            (this.unknownPolicy === "require-known" && capability?.status !== "known")
          ) {
            this.validation = {
              status: "invalid",
              issues: [
                {
                  field: "contextCompactor",
                  capability: "contextCompaction",
                  code: capability?.status === "unsupported" ? "unsupported" : "unknown",
                  message: "Native Context compaction capability is unavailable",
                },
              ],
            };
            throw new ModelRequestValidationError(this.validation);
          }
          const request: ModelRequest = {
            messages:
              snapshot.instructions === undefined
                ? snapshot.messages
                : [{ role: "system", content: [{ type: "text", text: snapshot.instructions }] }, ...snapshot.messages],
            tools: [],
          };
          const validation = this.validate(request, capabilities, {
            ...this.options,
            unknownPolicy: this.unknownPolicy,
          });
          if (capability?.status !== "known")
            this.validation = {
              status: "unknown",
              issues: [
                ...validation.issues,
                {
                  field: "contextCompactor",
                  capability: "contextCompaction",
                  code: "unknown",
                  message: "Native Context compaction capability is unknown",
                },
              ],
            };
          let success = false;
          try {
            const result = await compactor.compact(snapshot, compactOptions);
            success = true;
            return result;
          } finally {
            this.resolver.recordVerification(this.selection, request, success, false, ["contextCompaction"]);
          }
        },
      };
  }
  get limits(): ModelLimits | undefined {
    const limits: Partial<Record<keyof ModelLimits, number>> = {};
    const builtin = lookupModelCatalogEntry(this.selection.adapter, this.selection.model);
    for (const key of ["contextWindowTokens", "maxInputTokens", "maxOutputTokens"] as const) {
      const declarations = [
        this.model.limits?.[key],
        this.selection.capabilities?.fields?.[key],
        this.selection.providerConfig.capabilities?.fields?.[key],
      ];
      const resolved = [
        this.capabilities?.fields?.[key],
        ...Object.values(this.capabilities?.layers ?? {}).map((layer) => layer[key]),
      ].flatMap((capability) =>
        capability?.status === "known" && typeof capability.value === "number" ? [capability.value] : [],
      );
      const values = [...declarations, ...resolved].filter((value): value is number => typeof value === "number");
      if (builtin && key !== "maxInputTokens") {
        const source = this.capabilities?.layers?.model[key]?.source;
        if (
          (source === undefined || source === "builtin") &&
          this.model.limits?.[key] === undefined &&
          this.selection.capabilities?.fields?.[key] === undefined
        ) {
          values.push(
            key === "maxOutputTokens"
              ? (builtin.defaultOutputTokens ?? builtin.maxOutputTokens)
              : builtin.contextWindowTokens,
          );
        }
      }
      if (values.length > 0) limits[key] = Math.min(...values);
    }
    return Object.keys(limits).length === 0 ? undefined : limits;
  }
  get reportsAttempts() {
    return this.model.reportsAttempts;
  }
  get supportsRequestRecording(): boolean {
    return this.model.supportsRequestRecording === true;
  }
  get capabilityVersion() {
    return this.capabilities?.version;
  }
  get configuration(): Readonly<Record<string, string | number | boolean>> {
    const reasoningEffort = this.selection.options.reasoningEffort;
    return omitUndefined({
      provider: this.selection.provider,
      adapter: this.selection.adapter,
      model: this.selection.model,
      profile: this.selection.profile,
      reasoningEffort: typeof reasoningEffort === "string" ? reasoningEffort : undefined,
      capabilityVersion: this.capabilityVersion,
    });
  }
  get lastValidation() {
    return this.validation;
  }
  async getModelCapabilities(): Promise<ModelCapabilities> {
    this.capabilities = await this.resolver.resolve(this.selection);
    return this.capabilities;
  }
  async refreshCapabilities(): Promise<ModelCapabilities> {
    this.capabilities = await this.resolver.resolve(this.selection, { refresh: true });
    return this.capabilities;
  }
  async preflight(request: ModelRequest, options: ModelStreamOptions): Promise<void> {
    request = this.effectiveRequest(request);
    options.signal.throwIfAborted();
    const capabilities = await this.getModelCapabilities();
    options.signal.throwIfAborted();
    const {
      responseFormat: configuredFormat,
      unknownCapabilityPolicy: configuredPolicy,
      ...configuredParameters
    } = this.selection.options;
    const parameters: Record<string, unknown> = configuredParameters;
    const messages = this.selection.adapter === "anthropic-messages" || this.selection.adapter === "deepseek-messages";
    const reservation = this.selection.limits?.maxOutputTokens ?? (messages ? DEFAULT_MESSAGES_MAX_TOKENS : undefined);
    if (parameters.maxTokens === undefined && parameters.maxOutputTokens === undefined && reservation !== undefined) {
      const key = ["deepseek-chat", "deepseek-messages", "kimi-chat", "zhipu-chat", "anthropic-messages"].includes(
        this.selection.adapter,
      )
        ? "maxTokens"
        : "maxOutputTokens";
      parameters[key] = reservation;
    }
    this.validate(request, capabilities, {
      ...this.options,
      unknownPolicy: this.unknownPolicy,
      parameters: this.options.parameters ?? parameters,
      serverTools: this.searchCapabilities(request),
    });
  }
  async *stream(request: ModelRequest, options: ModelStreamOptions): AsyncIterable<ModelEvent> {
    request = this.effectiveRequest(request);
    await this.preflight(request, options);
    const capabilities = this.capabilities;
    if (capabilities === undefined)
      throw new ModelProtocolError("Model capability preflight did not resolve capabilities");
    let completed = false;
    let verified = false;
    let responseValidated = false;
    try {
      for await (const event of this.model.stream(request, options)) {
        if (event.type === "response.completed") {
          if (completed) throw new ModelProtocolError("Model emitted more than one response.completed event");
          completed = true;
          validateStructuredModelResponse(event.message, request, event);
          responseValidated = request.responseFormat !== undefined && (event.message.toolCalls?.length ?? 0) === 0;
          const limits = [
            capabilities.fields?.["tools.maxCalls"],
            ...Object.values(capabilities.layers ?? {}).map((layer) => layer["tools.maxCalls"]),
          ].flatMap((limit) => (limit?.status === "known" && typeof limit.value === "number" ? [limit.value] : []));
          if (
            (event.message.toolCalls?.length ?? 0) > 0 &&
            capabilities.fields?.["tools.maxCalls"]?.status === "unsupported"
          )
            throw new ModelResponseValidationError("Model response uses unsupported tools.maxCalls", event);
          if (limits.length > 0 && (event.message.toolCalls?.length ?? 0) > Math.min(...limits)) {
            throw new ModelResponseValidationError("Model response exceeds tools.maxCalls", event);
          }
        }
        yield event;
      }
      if (!completed) throw new ModelProtocolError("Model stream ended without a response.completed event");
      verified = true;
    } finally {
      this.resolver.recordVerification(
        this.selection,
        request,
        verified,
        responseValidated,
        this.searchCapabilities(request).map((key) => `serverTools.${key}` as const),
      );
    }
  }
  private validate(
    request: ModelRequest,
    capabilities: ModelCapabilities,
    options: ModelRequestValidationOptions,
  ): ModelRequestValidationResult {
    const fields = capabilities.fields;
    if (
      options.estimatedInputTokens === undefined &&
      (fields?.maxInputTokens?.status === "known" || fields?.contextWindowTokens?.status === "known")
    ) {
      // Use the Context byte heuristic for text and tool definitions. Media encodings are not text tokens.
      let bytes = request.tools.length ? Buffer.byteLength(JSON.stringify(request.tools)) : 0;
      for (const message of request.messages) {
        const content = message.content.filter(
          (part) => part.type !== "image" && part.type !== "audio" && part.type !== "file",
        );
        bytes += Buffer.byteLength(JSON.stringify({ ...message, content }));
      }
      options = { ...options, estimatedInputTokens: Math.ceil(bytes / 4) };
    }
    const validation = validateModelRequest(request, capabilities, options);
    this.validation = validation;
    if (validation.status === "invalid") throw new ModelRequestValidationError(validation);
    return validation;
  }
  private effectiveRequest(request: ModelRequest): ModelRequest {
    return request.responseFormat === undefined && this.responseFormat !== undefined
      ? { ...request, responseFormat: this.responseFormat }
      : request;
  }
  private searchCapabilities(request: ModelRequest): ("webSearch" | "webSearchWithFunctions")[] {
    const search = selectionWebSearch(this.selection);
    const enabled =
      (search !== undefined && search !== false) ||
      (this.selection.adapter === "openai-chat-completions" && this.selection.model === "gpt-5-search-api");
    return enabled ? ["webSearch", ...(request.tools.length > 0 ? ["webSearchWithFunctions" as const] : [])] : [];
  }
}
/** @experimental */
export function createCapabilityValidatedModel(
  model: Model,
  selection: ProviderModelSelection,
  options: CapabilityValidatedModelOptions = {},
): CapabilityValidatedModel {
  return new CapabilityValidatedModel(model, selection, options);
}

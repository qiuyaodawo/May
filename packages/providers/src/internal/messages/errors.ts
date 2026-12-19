import { ProviderError } from "../../errors.js";

/** @experimental */
export class AnthropicError extends ProviderError {}

/** @experimental */
export class AnthropicApiError extends AnthropicError {
  readonly status: number;
  readonly providerType: string | undefined;
  readonly requestId: string | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(options: {
    status: number;
    message: string;
    providerType?: string;
    requestId?: string;
    retryAfterMs?: number;
    cause?: unknown;
  }) {
    super("ANTHROPIC_API_ERROR", options.message, options.cause === undefined ? undefined : { cause: options.cause });
    this.status = options.status;
    this.providerType = options.providerType;
    this.requestId = options.requestId;
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** @experimental */
export class AnthropicStreamError extends AnthropicError {
  readonly providerType: string | undefined;
  readonly requestId: string | undefined;

  constructor(options: { message: string; providerType?: string; requestId?: string; cause?: unknown }) {
    super(
      "ANTHROPIC_STREAM_ERROR",
      options.message,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.providerType = options.providerType;
    this.requestId = options.requestId;
  }
}

/** @experimental */
export class AnthropicProtocolError extends AnthropicError {
  constructor(message: string, options?: ErrorOptions) {
    super("ANTHROPIC_PROTOCOL_ERROR", message, options);
  }
}

/** @experimental */
export class AnthropicFinishReasonError extends AnthropicError {
  readonly finishReason: string;

  constructor(finishReason: string, options?: ErrorOptions) {
    super("ANTHROPIC_INCOMPLETE_RESPONSE", `Anthropic stopped with finish reason "${finishReason}"`, options);
    this.finishReason = finishReason;
  }
}

import { ProviderError } from "../errors.js";

/** @experimental */
export class OpenAICompatibleError extends ProviderError {
  readonly provider: string;

  constructor(provider: string, code: string, message: string, options?: ErrorOptions) {
    super(code, message, options);
    this.provider = provider;
  }
}

/** @experimental */
export class OpenAICompatibleApiError extends OpenAICompatibleError {
  readonly status: number;
  readonly providerType: string | undefined;
  readonly providerCode: string | number | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(
    provider: string,
    codePrefix: string,
    options: {
      status: number;
      message: string;
      providerType?: string;
      providerCode?: string | number;
      retryAfterMs?: number;
      cause?: unknown;
    },
  ) {
    super(
      provider,
      `${codePrefix}_API_ERROR`,
      options.message,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.status = options.status;
    this.providerType = options.providerType;
    this.providerCode = options.providerCode;
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** @experimental */
export class OpenAICompatibleProtocolError extends OpenAICompatibleError {
  constructor(provider: string, codePrefix: string, message: string, options?: ErrorOptions) {
    super(provider, `${codePrefix}_PROTOCOL_ERROR`, message, options);
  }
}

/** @experimental */
export class OpenAICompatibleFinishReasonError extends OpenAICompatibleError {
  readonly finishReason: string;

  constructor(provider: string, codePrefix: string, finishReason: string, options?: ErrorOptions) {
    super(
      provider,
      `${codePrefix}_INCOMPLETE_RESPONSE`,
      `${provider} stopped with finish reason "${finishReason}"`,
      options,
    );
    this.finishReason = finishReason;
  }
}

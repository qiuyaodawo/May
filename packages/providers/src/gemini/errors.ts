import { ProviderError } from "../errors.js";

/** @experimental */
export class GeminiProtocolError extends ProviderError<"GEMINI_PROTOCOL_ERROR"> {
  constructor(message: string, options?: ErrorOptions) {
    super("GEMINI_PROTOCOL_ERROR", message, options);
  }
}

/** @experimental */
export class GeminiApiError extends ProviderError<"GEMINI_API_ERROR"> {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterMs?: number,
    options?: ErrorOptions,
  ) {
    super("GEMINI_API_ERROR", message, options);
  }
}

/** @experimental */
export class GeminiFinishReasonError extends ProviderError<"GEMINI_INCOMPLETE_RESPONSE"> {
  constructor(
    readonly finishReason: string,
    options?: ErrorOptions,
  ) {
    super("GEMINI_INCOMPLETE_RESPONSE", `Gemini stopped with finish reason "${finishReason}"`, options);
  }
}

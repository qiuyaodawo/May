import { omitUndefined } from "@sortedyuan/may/core";
import { ProviderError } from "../../errors.js";

/** @experimental */
export class OpenAIResponsesError extends ProviderError {
  readonly status: number | undefined;
  readonly providerType: string | undefined;
  readonly providerCode: string | undefined;
  readonly requestId: string | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(
    message: string,
    options: {
      status?: number;
      providerType?: string;
      providerCode?: string;
      requestId?: string;
      retryAfterMs?: number;
      cause?: unknown;
    } = {},
  ) {
    super("OPENAI_RESPONSES_ERROR", message, omitUndefined({ cause: options.cause }));
    this.status = options.status;
    this.providerType = options.providerType;
    this.providerCode = options.providerCode;
    this.requestId = options.requestId;
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** @experimental */
export class OpenAIResponsesProtocolError extends OpenAIResponsesError {
  override readonly code = "OPENAI_RESPONSES_PROTOCOL_ERROR";

  constructor(message: string, options: ErrorOptions = {}) {
    super(message, omitUndefined({ cause: options.cause }));
  }
}

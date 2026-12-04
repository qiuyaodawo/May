import { MayError } from "@sortedyuan/may/core";

/** @experimental */
export class ProviderError<Code extends string = string> extends MayError<Code> {}

/** @experimental */
export class ProviderAdapterRegistryError extends ProviderError {
  constructor(message: string, options?: ErrorOptions) {
    super("PROVIDER_ADAPTER_REGISTRY_ERROR", message, options);
  }
}

/** @experimental */
export class ProviderConfigurationError extends ProviderAdapterRegistryError {
  override readonly code = "PROVIDER_CONFIGURATION_ERROR";
}

/** @experimental */
export class ServerToolStateMismatchError extends ProviderError<"SERVER_TOOL_STATE_MISMATCH"> {
  constructor(options?: ErrorOptions) {
    super(
      "SERVER_TOOL_STATE_MISMATCH",
      "Continue unfinished server tools with the same adapter, model, baseURL and server tool configuration",
      options,
    );
  }
}

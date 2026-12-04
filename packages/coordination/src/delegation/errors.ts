import { MayError } from "@sortedyuan/may/core";

/** @experimental */
export class DelegationConfigError extends MayError<"DELEGATION_CONFIG_ERROR"> {
  constructor(message: string, options?: ErrorOptions) {
    super("DELEGATION_CONFIG_ERROR", message, options);
  }
}

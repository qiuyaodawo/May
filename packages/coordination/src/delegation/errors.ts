import { MayError } from "@sortedyuan/may/core";

/** @experimental */
export class DelegationConfigError extends MayError<"DELEGATION_CONFIG_ERROR"> {
  constructor(message: string, options?: ErrorOptions) {
    super("DELEGATION_CONFIG_ERROR", message, options);
  }
}

/** Quiescent tasks have unverified effects. Inspect and reconcile instead of replaying work.
 * @experimental
 */
export class DelegationRecoveryError extends MayError<"DELEGATION_RECOVERY_REQUIRED"> {
  constructor(
    readonly requestId: string,
    readonly taskIds: readonly string[],
  ) {
    super(
      "DELEGATION_RECOVERY_REQUIRED",
      `Sub-agent work needs verified recovery before it can continue. Request ${requestId}, tasks ${taskIds.join(", ")}. Verify interrupted effects before resolving these tasks. Do not replay them.`,
    );
  }
}

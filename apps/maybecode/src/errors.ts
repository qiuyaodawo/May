/** @experimental */
export class MaybeCodeUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MaybeCodeUsageError";
  }
}

export { DelegationConfigError as MaybeCodeConfigError } from "@sortedyuan/coordination/delegation";

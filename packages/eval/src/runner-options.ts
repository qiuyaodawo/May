import type { EvalRegistry } from "./registry.js";
import type { EvalStore, TrialState } from "./types.js";

/** @experimental */
export interface EvalRunnerOptions {
  readonly registry: EvalRegistry;
  readonly store: EvalStore;
  readonly signal?: AbortSignal;
  readonly onTrial?: (state: TrialState) => void | Promise<void>;
}

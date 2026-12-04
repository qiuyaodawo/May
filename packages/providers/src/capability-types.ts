import type { ModelCapabilityDeclaration, ModelCapabilityKey } from "@sortedyuan/config";
import type { ProviderModelSelection } from "./types.js";

/** @experimental */
export type ModelCapabilitySource = "user" | "provider" | "builtin" | "adapter" | "unknown";
/** @experimental */
export type CapabilityValue<T = ModelCapabilityDeclaration> =
  | { readonly status: "known"; readonly source: Exclude<ModelCapabilitySource, "unknown">; readonly value: T }
  | { readonly status: "unsupported"; readonly source: Exclude<ModelCapabilitySource, "unknown"> }
  | { readonly status: "unknown"; readonly source: "unknown" };
/** @experimental */
export type ReasoningEffortCapabilities =
  | {
      readonly status: "known";
      readonly source: Exclude<ModelCapabilitySource, "unknown">;
      readonly efforts: readonly string[];
      readonly defaultEffort?: string;
    }
  | { readonly status: "unsupported"; readonly source: Exclude<ModelCapabilitySource, "unknown"> }
  | { readonly status: "unknown"; readonly source: "unknown" };
/** @experimental */
export type ModelCapabilityFields = Readonly<Partial<Record<ModelCapabilityKey, CapabilityValue>>>;
/** @experimental */
export interface ModelCapabilityDiscovery {
  readonly name?: string;
  discoverReasoningEffort?(selection: ProviderModelSelection): Promise<ReasoningEffortCapabilities | undefined>;
  discoverCapabilities?(
    selection: ProviderModelSelection,
    fields?: readonly ModelCapabilityKey[],
  ): Promise<ModelCapabilityFields | undefined>;
}

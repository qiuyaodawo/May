/** @experimental */
export type CachePolicy = "auto" | "off";

/** @experimental */
export interface CachePolicyInput {
  readonly adapter: string;
  readonly policy: CachePolicy;
  readonly hasSystem: boolean;
  readonly hasTools: boolean;
  readonly hasConversation: boolean;
}

/** @experimental */
export type CacheBreakpoint = "last-tool" | "system" | "conversation";

/** @experimental */
export function compileCachePolicy(input: CachePolicyInput): readonly CacheBreakpoint[] {
  if (input.policy === "off" || input.adapter !== "anthropic-messages") return [];
  const breakpoints: CacheBreakpoint[] = [];
  if (input.hasTools) breakpoints.push("last-tool");
  if (input.hasSystem) breakpoints.push("system");
  if (input.hasConversation) breakpoints.push("conversation");
  return breakpoints;
}

import type { MayConfig } from "@sortedyuan/config";

export interface MaybeClawDependencies {
  readonly loadConfig?: (options: { path?: string }) => Promise<MayConfig>;
  readonly stdout?: { write(text: string): unknown };
  readonly stderr?: { write(text: string): unknown };
  readonly signal?: AbortSignal;
  readonly openUrl?: (target: string) => Promise<unknown>;
}

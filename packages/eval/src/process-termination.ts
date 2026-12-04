import type { ChildProcess } from "node:child_process";
import { terminateProcessTree, type TerminateProcessTreeOptions } from "@sortedyuan/may/storage";

const DEFAULT_TERMINATION_TIMEOUT_MS = 5_000;
const DEFAULT_DRAIN_TIMEOUT_MS = 2_000;
let activeDrainTimeoutMs = DEFAULT_DRAIN_TIMEOUT_MS;

export function setEvalProcessDrainTimeoutForTesting(timeoutMs?: number): void {
  activeDrainTimeoutMs = timeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
}

export function getEvalProcessDrainTimeoutMs(): number {
  return activeDrainTimeoutMs;
}

export async function terminateEvalChildProcess(
  child: Pick<ChildProcess, "pid" | "exitCode" | "signalCode">,
  {
    timeoutMs = DEFAULT_TERMINATION_TIMEOUT_MS,
    ...options
  }: TerminateProcessTreeOptions & { readonly timeoutMs?: number } = {},
): Promise<boolean> {
  try {
    return await terminateProcessTree(child, timeoutMs, options);
  } catch {
    return false;
  }
}

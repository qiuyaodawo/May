import type { ChildProcess } from "node:child_process";
import {
  ProcessTerminationError,
  runBoundedCommand as runCommand,
  terminateHostProcess as terminateHost,
  terminateProcessTree,
  terminateWindowsProcessTree as terminateWindows,
  waitForProcessGroupExit as waitForGroup,
} from "@sortedyuan/may/storage";
import { CodingToolError } from "./errors.js";

export { parseProcessGroupMembers } from "@sortedyuan/may/storage";

const DEFAULT_TERMINATION_TIMEOUT_MS = 10_000;
let activeHostProcessCloseTimeoutMs = DEFAULT_TERMINATION_TIMEOUT_MS;
const abandonedChildListeners = new WeakMap<ChildProcess, Set<(error: unknown) => void>>();

export function setHostProcessCloseTimeoutForTesting(timeoutMs?: number): void {
  activeHostProcessCloseTimeoutMs = timeoutMs ?? DEFAULT_TERMINATION_TIMEOUT_MS;
}

export function getHostProcessCloseTimeoutMs(): number {
  return activeHostProcessCloseTimeoutMs;
}

export function onHostChildAbandoned(child: ChildProcess, listener: (error: unknown) => void): () => void {
  let listeners = abandonedChildListeners.get(child);
  if (listeners === undefined) {
    listeners = new Set();
    abandonedChildListeners.set(child, listeners);
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyHostChildAbandoned(child: ChildProcess, error: unknown): void {
  const listeners = abandonedChildListeners.get(child);
  if (listeners === undefined) return;
  abandonedChildListeners.delete(child);
  for (const listener of listeners) listener(error);
}

async function codingError<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    if (error instanceof ProcessTerminationError) {
      const code =
        error.code === "PROCESS_TREE_TIMEOUT"
          ? "CODING_EXECUTION_TERMINATION_TIMEOUT"
          : "CODING_EXECUTION_TERMINATION_FAILED";
      throw new CodingToolError(code, error.message, { cause: error });
    }
    throw error;
  }
}

export function runBoundedCommand(...args: Parameters<typeof runCommand>): Promise<string> {
  return codingError(runCommand(...args));
}

export function waitForProcessGroupExit(...args: Parameters<typeof waitForGroup>): Promise<void> {
  return codingError(waitForGroup(...args));
}

export function terminateHostProcess(...args: Parameters<typeof terminateHost>): Promise<void> {
  return codingError(terminateHost(...args));
}

export function terminateWindowsProcessTree(...args: Parameters<typeof terminateWindows>): Promise<void> {
  return codingError(terminateWindows(...args));
}

export async function terminateDetachedChildProcess(...args: Parameters<typeof terminateProcessTree>): Promise<void> {
  await codingError(terminateProcessTree(...args));
}

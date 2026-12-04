/** @experimental */
export const HISTORY_MEMORY_STATE_KEY = "may.history-memory.notes";

export function isHistoryMemoryStateKey(key: string, stateKey: string): boolean {
  return key === stateKey || key === "maybecode.context-notes";
}

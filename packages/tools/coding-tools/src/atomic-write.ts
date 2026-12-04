import { writeFileDurable } from "@sortedyuan/may/storage";

/**
 * Commit complete contents, never truncate the destination on cancellation.
 * @experimental
 */
export async function atomicWriteText(path: string, text: string, signal: AbortSignal): Promise<void> {
  await writeFileDurable(path, text, { signal, preserveMode: true, mode: 0o666 });
}

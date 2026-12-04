/** @experimental */
export async function raceWithSignal<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort = () => {};
  const cancellation = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([cancellation, operation]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** @experimental */
export class BackgroundTaskGroup {
  private readonly pending = new Set<Promise<void>>();
  private failure: Error | undefined;

  track(operation: Promise<unknown>): void {
    const task = operation.then(
      () => {
        this.pending.delete(task);
      },
      (error: unknown) => {
        this.recordFailure(error);
        this.pending.delete(task);
      },
    );
    this.pending.add(task);
  }

  recordFailure(error: unknown): Error {
    const failure = error instanceof Error ? error : new Error(String(error));
    this.failure ??= failure;
    return failure;
  }

  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all(this.pending);
  }

  throwIfFailed(): void {
    if (this.failure !== undefined) throw this.failure;
  }
}

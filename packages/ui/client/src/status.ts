/**
 * Internal lightweight status hook for `ApplicationUiHost` and `createUiRouter` (`GET /api/ui/status`).
 * Avoids full snapshot assembly and git subprocesses for background runtime monitors without altering
 * the public `UiHost` interface.
 */
export interface UiHostStatus {
  readonly version: 1;
  readonly hostId: string;
  readonly revision: number;
  readonly activeRun: boolean;
  readonly interactionIds: readonly string[];
}

const STATUS_READERS = new WeakMap<object, () => UiHostStatus>();

export function registerHostStatusReader(host: object, reader: () => UiHostStatus): void {
  STATUS_READERS.set(host, reader);
}

export function readHostStatus(host: object): UiHostStatus | undefined {
  return STATUS_READERS.get(host)?.();
}

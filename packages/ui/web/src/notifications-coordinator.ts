import type { WebUiPreferenceStorage } from "./dom.js";

/** @experimental */
export interface CoordinatorNotification {
  readonly eventId: string;
  readonly title: string;
  readonly body: string;
}

/** @experimental */
export interface NotificationCoordinatorOptions {
  readonly lockName?: string;
  readonly dedupeWindowMs?: number;
  readonly storageKey?: string;
  readonly storage?: WebUiPreferenceStorage;
  readonly notify?: (payload: CoordinatorNotification) => void;
}

/** @experimental */
export interface NotificationCoordinator {
  isTabFocused(): boolean;
  notifyIfBackground(payload: CoordinatorNotification): Promise<boolean>;
  dispose(): void;
}

interface WebLockLike {
  readonly name: string;
}

interface LockManagerLike {
  request<T>(
    name: string,
    options: { mode?: "exclusive" | "shared"; ifAvailable?: boolean },
    callback: (lock: WebLockLike | null) => T | Promise<T>,
  ): Promise<T>;
}

const DEFAULT_LOCK_NAME = "may.ui.focus.v1";
const DEFAULT_STORAGE_KEY = "may.ui.notifications.dedupe.v1";
const DEFAULT_DEDUPE_WINDOW_MS = 30_000;

function readLockManager(): LockManagerLike | undefined {
  const nav = globalThis.navigator as { readonly locks?: LockManagerLike } | undefined;
  return nav?.locks && typeof nav.locks.request === "function" ? nav.locks : undefined;
}

function defaultStorage(): WebUiPreferenceStorage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function defaultBrowserNotify(payload: CoordinatorNotification): void {
  if (typeof Notification === "undefined") return;
  if (Notification.permission !== "granted") return;
  try {
    new Notification(payload.title, { body: payload.body, tag: payload.eventId });
  } catch {
    // Ignore notification errors in restricted browser contexts.
  }
}

function readSeenMap(
  storage: WebUiPreferenceStorage | undefined,
  key: string,
  now: number,
  windowMs: number,
): Record<string, number> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(key);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const fresh: Record<string, number> = {};
    for (const [id, ts] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof ts === "number" && now - ts < windowMs) fresh[id] = ts;
    }
    return fresh;
  } catch {
    return {};
  }
}

function writeSeenMap(storage: WebUiPreferenceStorage | undefined, key: string, map: Record<string, number>): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(map));
  } catch {
    // Storage may be unavailable or full.
  }
}

/**
 * Cross-tab focus-aware notification deduplicator using the Web Locks API (with graceful fallback).
 *
 * - Focused tabs hold a shared focus lock (`mode: "shared"`).
 * - Before notifying, a tab probes an exclusive lock with `ifAvailable: true`:
 *   if unavailable, another tab is focused and the notification is suppressed.
 * - Inside the exclusive lock, events are deduplicated by `eventId` across tabs.
 * @experimental
 */
export function createNotificationCoordinator(options: NotificationCoordinatorOptions = {}): NotificationCoordinator {
  const lockName = options.lockName ?? DEFAULT_LOCK_NAME;
  const dedupeWindowMs = options.dedupeWindowMs ?? DEFAULT_DEDUPE_WINDOW_MS;
  const storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY;
  const storage = options.storage ?? defaultStorage();
  const deliver = options.notify ?? defaultBrowserNotify;
  const locks = readLockManager();

  const localSeen = new Map<string, number>();
  const pendingReleases = new Set<() => void>();
  let lockGeneration = 0;
  let focusHeld = false;
  let disposed = false;

  const isWindowFocused = (): boolean => {
    if (typeof document === "undefined") return false;
    return document.visibilityState === "visible" && (typeof document.hasFocus !== "function" || document.hasFocus());
  };

  const releaseLock = () => {
    focusHeld = false;
    lockGeneration += 1;
    const resolvers = [...pendingReleases];
    pendingReleases.clear();
    for (const release of resolvers) release();
  };

  const acquireLock = () => {
    if (disposed || focusHeld) return;
    focusHeld = true;
    const generation = ++lockGeneration;
    if (!locks) return;
    locks
      .request(lockName, { mode: "shared" }, () => {
        if (!focusHeld || disposed || generation !== lockGeneration) return;
        return new Promise<void>((resolve) => {
          pendingReleases.add(resolve);
        });
      })
      .catch(() => {
        if (generation === lockGeneration) {
          focusHeld = false;
        }
      });
  };

  const syncFocus = () => {
    if (isWindowFocused()) acquireLock();
    else releaseLock();
  };

  const onVisibilityChange = () => syncFocus();
  const onFocus = () => syncFocus();
  const onBlur = () => releaseLock();
  const onPageHide = () => releaseLock();

  if (typeof window !== "undefined" && typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    window.addEventListener("pagehide", onPageHide);
    syncFocus();
  }

  const recordAndDeliver = (payload: CoordinatorNotification): boolean => {
    const now = Date.now();
    for (const [id, ts] of localSeen) {
      if (now - ts >= dedupeWindowMs) localSeen.delete(id);
    }
    if (localSeen.has(payload.eventId)) return false;
    const sharedSeen = readSeenMap(storage, storageKey, now, dedupeWindowMs);
    if (sharedSeen[payload.eventId] !== undefined) {
      localSeen.set(payload.eventId, sharedSeen[payload.eventId] ?? now);
      return false;
    }
    localSeen.set(payload.eventId, now);
    sharedSeen[payload.eventId] = now;
    writeSeenMap(storage, storageKey, sharedSeen);
    deliver(payload);
    return true;
  };

  return {
    isTabFocused: isWindowFocused,
    async notifyIfBackground(payload: CoordinatorNotification): Promise<boolean> {
      if (disposed || isWindowFocused()) return false;
      if (!locks) {
        return recordAndDeliver(payload);
      }
      try {
        return await locks.request(lockName, { mode: "exclusive", ifAvailable: true }, (lock) => {
          if (!lock || disposed || isWindowFocused()) return false;
          return recordAndDeliver(payload);
        });
      } catch {
        return false;
      }
    },
    dispose() {
      disposed = true;
      releaseLock();
      localSeen.clear();
      if (typeof window !== "undefined" && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
        window.removeEventListener("focus", onFocus);
        window.removeEventListener("blur", onBlur);
        window.removeEventListener("pagehide", onPageHide);
      }
    },
  };
}

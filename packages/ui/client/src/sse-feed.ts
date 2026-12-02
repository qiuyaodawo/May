import type { ServerResponse } from "node:http";

/**
 * Writable sink abstraction for an SSE subscriber (satisfied by Node `ServerResponse`).
 * @experimental
 */
export interface SseWritableSink {
  readonly destroyed: boolean;
  write(chunk: string): boolean;
  destroy(): void;
  once(event: "drain" | "close", listener: () => void): unknown;
  removeListener(event: "drain" | "close", listener: () => void): unknown;
}

/** @experimental */
export interface SseFeedSubscriberOptions {
  readonly mode: "interactive" | "status";
  readonly onDisconnect?: (reason: "closed" | "backpressure" | "feed-closed") => void;
}

/** @experimental */
export interface SseEventFeedOptions {
  readonly maxSubscribers?: number;
  readonly maxQueueFrames?: number;
  readonly coalesceMs?: number;
  readonly interactiveHeartbeatMs?: number;
  readonly statusHeartbeatMs?: number;
  readonly encodeInvalidation: () => string;
}

interface SubscriberEntry {
  readonly sink: SseWritableSink;
  readonly mode: "interactive" | "status";
  readonly queue: string[];
  draining: boolean;
  closed: boolean;
  readonly onDrain: () => void;
  readonly onClose: () => void;
  readonly onDisconnect?: (reason: "closed" | "backpressure" | "feed-closed") => void;
}

const DEFAULT_MAX_SUBSCRIBERS = 16;
const DEFAULT_MAX_QUEUE_FRAMES = 256;
const DEFAULT_COALESCE_MS = 120;
const DEFAULT_INTERACTIVE_HEARTBEAT_MS = 2_000;
const DEFAULT_STATUS_HEARTBEAT_MS = 15_000;
const INTERACTIVE_HEARTBEAT_FRAME = "event: invalidate\ndata: {}\n\n";
const STATUS_HEARTBEAT_FRAME = ": keepalive\n\n";

/**
 * Encode-once, bounded-queue SSE fan-out feed.
 *
 * - Zero serialization or timer work when idle (0 subscribers).
 * - Coalesces bursts into a single encoded frame shared across all subscribers.
 * - Enforces a bounded per-client queue and disconnects slow/stalled clients on overflow
 *   without blocking healthy subscribers or host transitions.
 * @experimental
 */
export class SseEventFeed {
  private readonly maxSubscribers: number;
  private readonly maxQueueFrames: number;
  private readonly coalesceMs: number;
  private readonly interactiveHeartbeatMs: number;
  private readonly statusHeartbeatMs: number;
  private readonly encodeInvalidation: () => string;

  private readonly subscribers = new Set<SubscriberEntry>();
  private interactiveCount = 0;
  private statusCount = 0;
  private coalesceTimer: ReturnType<typeof setTimeout> | undefined;
  private interactiveHeartbeat: ReturnType<typeof setInterval> | undefined;
  private statusHeartbeat: ReturnType<typeof setInterval> | undefined;
  private closed = false;

  constructor(options: SseEventFeedOptions) {
    this.maxSubscribers = options.maxSubscribers ?? DEFAULT_MAX_SUBSCRIBERS;
    this.maxQueueFrames = Math.max(1, options.maxQueueFrames ?? DEFAULT_MAX_QUEUE_FRAMES);
    this.coalesceMs = Math.max(0, options.coalesceMs ?? DEFAULT_COALESCE_MS);
    this.interactiveHeartbeatMs = options.interactiveHeartbeatMs ?? DEFAULT_INTERACTIVE_HEARTBEAT_MS;
    this.statusHeartbeatMs = options.statusHeartbeatMs ?? DEFAULT_STATUS_HEARTBEAT_MS;
    this.encodeInvalidation = options.encodeInvalidation;
  }

  get size(): number {
    return this.subscribers.size;
  }

  canAccept(): boolean {
    return !this.closed && this.subscribers.size < this.maxSubscribers;
  }

  /**
   * Registers a connected SSE sink. Returns false if the feed is closed or at capacity.
   */
  subscribe(sink: SseWritableSink | ServerResponse, options: SseFeedSubscriberOptions): boolean {
    if (!this.canAccept() || sink.destroyed) return false;
    const entry: SubscriberEntry = {
      sink,
      mode: options.mode,
      queue: [],
      draining: false,
      closed: false,
      onDrain: () => this.flush(entry),
      onClose: () => this.remove(entry, "closed", false),
      ...(options.onDisconnect ? { onDisconnect: options.onDisconnect } : {}),
    };
    this.subscribers.add(entry);
    if (options.mode === "status") this.statusCount += 1;
    else this.interactiveCount += 1;
    sink.once("close", entry.onClose);
    this.syncHeartbeats();
    this.enqueue(entry, ": connected\n\n");
    return true;
  }

  /**
   * Schedules a coalesced invalidation broadcast. No-op when no subscribers are connected.
   */
  notify(): void {
    if (this.closed || this.subscribers.size === 0 || this.coalesceTimer !== undefined) return;
    if (this.coalesceMs === 0) {
      this.broadcastInvalidation();
      return;
    }
    this.coalesceTimer = setTimeout(() => {
      this.coalesceTimer = undefined;
      this.broadcastInvalidation();
    }, this.coalesceMs);
  }

  /**
   * Encodes a single invalidation frame once and fans it out to all connected subscribers.
   */
  broadcastInvalidation(): void {
    if (this.closed || this.subscribers.size === 0) return;
    const payload = this.encodeInvalidation();
    const frame = `event: invalidate\ndata: ${payload}\n\n`;
    this.fanOut(frame);
  }

  /**
   * Broadcasts a pre-encoded immutable SSE frame to subscribers (optionally filtered by mode).
   */
  fanOut(frame: string, mode?: "interactive" | "status"): void {
    if (this.closed || this.subscribers.size === 0) return;
    for (const entry of [...this.subscribers]) {
      if (mode && entry.mode !== mode) continue;
      this.enqueue(entry, frame);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.coalesceTimer !== undefined) {
      clearTimeout(this.coalesceTimer);
      this.coalesceTimer = undefined;
    }
    if (this.interactiveHeartbeat !== undefined) {
      clearInterval(this.interactiveHeartbeat);
      this.interactiveHeartbeat = undefined;
    }
    if (this.statusHeartbeat !== undefined) {
      clearInterval(this.statusHeartbeat);
      this.statusHeartbeat = undefined;
    }
    for (const entry of [...this.subscribers]) {
      this.remove(entry, "feed-closed", true);
    }
  }

  private enqueue(entry: SubscriberEntry, frame: string): void {
    if (entry.closed || entry.sink.destroyed) {
      this.remove(entry, "closed", false);
      return;
    }
    if (!entry.draining && entry.queue.length === 0) {
      let ok = false;
      try {
        ok = entry.sink.write(frame);
      } catch {
        this.remove(entry, "closed", true);
        return;
      }
      if (!ok) {
        entry.draining = true;
        entry.sink.once("drain", entry.onDrain);
      }
      return;
    }
    if (entry.queue.length >= this.maxQueueFrames) {
      this.remove(entry, "backpressure", true);
      return;
    }
    entry.queue.push(frame);
  }

  private flush(entry: SubscriberEntry): void {
    if (entry.closed || entry.sink.destroyed) {
      this.remove(entry, "closed", false);
      return;
    }
    entry.draining = false;
    while (entry.queue.length > 0) {
      const next = entry.queue.shift();
      if (next === undefined) break;
      let ok = false;
      try {
        ok = entry.sink.write(next);
      } catch {
        this.remove(entry, "closed", true);
        return;
      }
      if (!ok) {
        entry.draining = true;
        entry.sink.once("drain", entry.onDrain);
        return;
      }
    }
  }

  private remove(
    entry: SubscriberEntry,
    reason: "closed" | "backpressure" | "feed-closed",
    destroySink: boolean,
  ): void {
    if (entry.closed) return;
    entry.closed = true;
    entry.queue.length = 0;
    entry.sink.removeListener("drain", entry.onDrain);
    entry.sink.removeListener("close", entry.onClose);
    if (this.subscribers.delete(entry)) {
      if (entry.mode === "status") this.statusCount = Math.max(0, this.statusCount - 1);
      else this.interactiveCount = Math.max(0, this.interactiveCount - 1);
      this.syncHeartbeats();
    }
    if (destroySink && !entry.sink.destroyed) {
      entry.sink.destroy();
    }
    entry.onDisconnect?.(reason);
  }

  private syncHeartbeats(): void {
    if (this.closed) return;
    if (this.subscribers.size === 0 && this.coalesceTimer !== undefined) {
      clearTimeout(this.coalesceTimer);
      this.coalesceTimer = undefined;
    }
    if (this.interactiveCount > 0 && this.interactiveHeartbeat === undefined) {
      this.interactiveHeartbeat = setInterval(() => {
        this.fanOut(INTERACTIVE_HEARTBEAT_FRAME, "interactive");
      }, this.interactiveHeartbeatMs);
    } else if (this.interactiveCount === 0 && this.interactiveHeartbeat !== undefined) {
      clearInterval(this.interactiveHeartbeat);
      this.interactiveHeartbeat = undefined;
    }

    if (this.statusCount > 0 && this.statusHeartbeat === undefined) {
      this.statusHeartbeat = setInterval(() => {
        this.fanOut(STATUS_HEARTBEAT_FRAME, "status");
      }, this.statusHeartbeatMs);
    } else if (this.statusCount === 0 && this.statusHeartbeat !== undefined) {
      clearInterval(this.statusHeartbeat);
      this.statusHeartbeat = undefined;
    }
  }
}

export interface Snapshot {
  readonly observedAt: number;
  readonly expiresAt: number;
}

export class DiscoveryCache<T extends Snapshot> {
  private readonly cache = new Map<string, T>();
  private readonly pending = new Map<string, Promise<T>>();
  constructor(private readonly maxEntries: number) {}
  invalidate(prefix = ""): void {
    for (const key of [...this.cache.keys(), ...this.pending.keys()]) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
        this.pending.delete(key);
      }
    }
  }
  async read(
    key: string,
    refresh: boolean,
    load: () => Promise<T>,
    cacheable: (value: T) => boolean = () => true,
  ): Promise<T> {
    const cached = this.cache.get(key);
    this.cache.delete(key);
    if (!refresh && cached && cached.expiresAt > Date.now()) {
      this.cache.set(key, cached);
      return cached;
    }
    const active = this.pending.get(key);
    if (active) return active;
    if (this.pending.size >= this.maxEntries) throw new RangeError("Capability discovery concurrency limit exceeded");
    const operation = load();
    this.pending.set(key, operation);
    try {
      const result = await operation;
      if (this.pending.get(key) === operation && cacheable(result)) {
        this.cache.set(key, result);
        while (this.cache.size > this.maxEntries) {
          const oldest = this.cache.keys().next();
          if (oldest.done) throw new Error("Capability cache has no entry to evict");
          this.cache.delete(oldest.value);
        }
      }
      return result;
    } finally {
      if (this.pending.get(key) === operation) this.pending.delete(key);
    }
  }
}

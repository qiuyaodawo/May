import type { Tool } from "@modelcontextprotocol/client";
import { McpStaleToolError } from "./errors.js";
import { hostFailure } from "./host-services.js";
import type { McpServerCatalog } from "./types.js";
import { fingerprint } from "./value-support.js";

interface LegacyConnection {
  close(): Promise<void>;
  discover(signal: AbortSignal): Promise<Omit<McpServerCatalog, "serverId" | "revision">>;
  install(tools: readonly Tool[]): unknown;
  invalidate(): void;
  protocolVersion(): string | undefined;
  updateCatalog(catalog: McpServerCatalog): void;
}

interface LegacyIsolationOptions<Connection> {
  readonly serverId: string;
  currentCatalog(): McpServerCatalog | undefined;
  isStale(): boolean;
  checkAuthorization(): Promise<void>;
  protocolVersion(): string | undefined;
  open(signal: AbortSignal, onChanged: () => void, guard: () => Promise<void>): Promise<Connection>;
}

export class LegacyIsolation<Connection extends LegacyConnection> {
  private readonly operations = new Set<Promise<unknown>>();

  constructor(private readonly options: LegacyIsolationOptions<Connection>) {}

  run<T>(signal: AbortSignal, work: (connection: Connection, signal: AbortSignal) => Promise<T>): Promise<T> {
    const { serverId } = this.options;
    if (this.operations.size >= 8) return Promise.reject(hostFailure(serverId, "legacy operation limit exceeded"));
    const operation = (async () => {
      const catalog = this.options.currentCatalog();
      if (catalog === undefined) throw hostFailure(serverId, "missing legacy catalog");
      let isolated: Connection | undefined;
      let changes = 0;
      const guard = async () => {
        signal.throwIfAborted();
        await this.options.checkAuthorization();
        const current = this.options.currentCatalog();
        if (this.options.isStale() || current === undefined || fingerprint(current) !== fingerprint(catalog))
          throw new McpStaleToolError(serverId);
      };
      try {
        isolated = await this.options.open(
          signal,
          () => {
            changes++;
            isolated?.invalidate();
          },
          guard,
        );
        const stamp = changes;
        const candidate = await isolated.discover(signal);
        const { serverId: _id, revision: _revision, ...expected } = catalog;
        if (
          changes !== stamp ||
          isolated.protocolVersion() !== this.options.protocolVersion() ||
          fingerprint(candidate) !== fingerprint(expected)
        )
          throw hostFailure(serverId, "isolated legacy catalog differs; refresh before using it");
        isolated.install(candidate.tools);
        isolated.updateCatalog({ ...candidate, serverId, revision: catalog.revision });
        await guard();
        return await work(isolated, signal);
      } finally {
        await isolated?.close();
      }
    })();
    this.operations.add(operation);
    return operation.finally(() => {
      this.operations.delete(operation);
    });
  }

  async drain(): Promise<void> {
    await Promise.allSettled(this.operations);
  }
}

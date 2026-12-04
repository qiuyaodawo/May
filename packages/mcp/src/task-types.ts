import type { McpInteractionOwner } from "./interactions.js";
import type { McpRemoteTask, McpTaskStatus } from "./tasks.js";

/** @experimental */
export interface McpTaskBinding {
  readonly serverId: string;
  readonly protocolVersion: "2026-07-28";
  readonly endpointIdentity: string;
  readonly toolName: string;
  readonly toolDefinitionHash: string;
}

/** @experimental */
export interface McpTaskInputClaim {
  readonly id: string;
  readonly fingerprint: string;
  readonly state: "claimed" | "submitted" | "acknowledged" | "abandoned";
  readonly samplingReserved?: true;
  readonly samplingReservations?: number;
  readonly expiresAt?: number;
}

/** @experimental */
export interface McpTaskRecord {
  readonly version: 1;
  readonly id: string;
  readonly owner: McpInteractionOwner;
  readonly binding: McpTaskBinding;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly status: "starting" | "uncertain" | McpTaskStatus;
  readonly remote?: Omit<McpRemoteTask, "statusMessage">;
  readonly cancellation?: "requested" | "acknowledged";
  readonly inputs: Readonly<Record<string, McpTaskInputClaim>>;
  readonly samplingCalls: number;
  readonly samplingTokens: number;
  readonly initialUsage?: { readonly inputs: number; readonly samplingCalls: number; readonly samplingTokens: number };
  readonly inputAttempts?: number;
}

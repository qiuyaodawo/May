import type { AgentApplicationEvent } from "@sortedyuan/may";
import type { MaybeCodeModelInfo } from "./application-options.js";
import type { ToolChangePreview } from "@sortedyuan/coding-tools/change-preview";
import type { McpClientEvent, McpInteractionEvent } from "@sortedyuan/mcp";
import type { DelegationEvent } from "@sortedyuan/coordination/delegation/types";
export type { DelegationRun as MaybeCodeRun } from "@sortedyuan/coordination/delegation/types";

/** @experimental */
export type MaybeCodeSessionEvent =
  | { type: "workspace.git.changed"; checkpoint: import("@sortedyuan/git-workspace").GitCheckpoint }
  | import("@sortedyuan/goals").GoalEvent
  | DelegationEvent
  | AgentApplicationEvent
  | {
      type: "change.preview";
      runId: string;
      step: number;
      toolCallId: string;
      preview: ToolChangePreview;
    };
/** @experimental */
export type MaybeCodeEvent =
  | import("@sortedyuan/may").AgentSessionForkedEvent
  | { type: "permission-mode.changed"; mode: import("./policy.js").MaybeCodePermissionMode }
  | MaybeCodeSessionEvent
  | McpClientEvent
  | McpInteractionEvent
  | { type: "mcp.resource.updated"; serverId: string; uri: string }
  | { type: "mcp.resource.watch-closed"; serverId: string; uri: string; reason: string }
  | {
      type: "session.changed";
      sessionId: string;
      resumed: boolean;
    }
  | {
      type: "model.changed";
      model: MaybeCodeModelInfo;
    }
  | {
      type: "model.default.changed";
      profile: string;
    };

export type MaybeCodeProductEvent = Extract<
  MaybeCodeEvent,
  | { type: "model.changed" }
  | { type: "permission-mode.changed" }
  | { type: "model.default.changed" }
  | { type: "mcp.resource.updated" }
  | { type: "mcp.resource.watch-closed" }
  | { type: "mcp.server.connected" }
  | { type: "mcp.interaction.requested" }
  | { type: "mcp.interaction.settled" }
  | { type: "mcp.server.catalog-updated" }
  | { type: "mcp.server.failed" }
  | { type: "mcp.server.disconnected" }
>;

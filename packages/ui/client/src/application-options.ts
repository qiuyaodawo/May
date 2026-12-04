import { type MediaReader } from "@sortedyuan/media";
import type { PersistentPermissionRule } from "@sortedyuan/may/permissions";
import {
  type UiChoice,
  type UiCommand,
  type UiCompletion,
  type UiControls,
  type UiImageAttachmentInput,
  type UiPanel,
  type UiProduct,
  type UiReceipt,
} from "./protocol.js";

/** @experimental */
export interface ApplicationUiOptions {
  readonly workspace?: () => Promise<import("./protocol.js").UiWorkspaceGit | undefined>;
  readonly forkPoints?: (sessionId: string) => Promise<readonly import("./protocol.js").UiForkPoint[]>;
  readonly checkpoints?: (sessionId: string) => Promise<readonly import("./protocol.js").UiCheckpoint[]>;
  readonly worktrees?: () => Promise<readonly import("./protocol.js").UiWorktree[]>;
  readonly badges?: () => readonly import("./protocol.js").UiBadge[];
  readonly contextUsage?: () => Promise<import("./protocol.js").UiContextUsage | undefined>;
  readonly readMedia?: MediaReader;
  readonly events?: AsyncIterable<{ type: string }>;
  readonly closeApplication?: boolean;
  readonly product: UiProduct;
  readonly panels?: () => Promise<readonly UiPanel[]>;
  readonly choices?: () => Promise<readonly UiChoice[]>;
  readonly commands?: readonly string[];
  readonly execute?: (command: UiCommand) => Promise<UiReceipt>;
  readonly controls?: () => UiControls;
  readonly concurrentCommands?: readonly string[];
  readonly interactionCommands?: readonly string[];
  readonly available?: (name: string) => boolean;
  readonly complete?: (text: string) => Promise<readonly UiCompletion[]>;
  readonly submit?: (text: string, attachments?: readonly UiImageAttachmentInput[]) => Promise<UiReceipt | undefined>;
  readonly onApprovalFeedback?: (
    requestId: string,
    decision: "allow" | "allow-session" | "allow-persistent" | "deny",
    feedback: string,
  ) => void | Promise<void>;
  readonly permissionActor?: () => string;
  readonly permissionRules?: {
    readonly list: () => Promise<readonly PersistentPermissionRule[]>;
    readonly revoke: (id: string) => Promise<boolean>;
    readonly create?: (sourceId: string, decision: "allow" | "deny") => Promise<PersistentPermissionRule>;
  };
}

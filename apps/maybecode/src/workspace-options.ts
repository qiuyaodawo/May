import type { ProjectGitWorkspaceOptions } from "@sortedyuan/git-workspace";
import type { ContextBudget } from "@sortedyuan/may/context";
import type { Model } from "@sortedyuan/may/core";
import type { SessionCatalog } from "@sortedyuan/may/session";
import type { McpClientPool } from "@sortedyuan/mcp";
import type { ModelCapabilities } from "@sortedyuan/providers";
import type { MaybeCodeApplicationSettings, MaybeCodeModelInfo } from "./application-options.js";
import type { MaybeCodeModelProfile } from "./controller.js";
import type { MaybeCodePermissionMode } from "./policy.js";

export interface MaybeCodeModelConfiguration {
  readonly model: Model;
  readonly modelInfo: MaybeCodeModelInfo;
  readonly contextBudget?: ContextBudget;
}

export interface MaybeCodeWorkspaceOptions extends Omit<MaybeCodeApplicationSettings, "sessionId" | "resume"> {
  readonly git?: false | Omit<ProjectGitWorkspaceOptions, "workspace">;
  readonly configureWorkspace?: (
    workspace: string,
  ) => Partial<MaybeCodeApplicationSettings> | Promise<Partial<MaybeCodeApplicationSettings>>;
  readonly releaseWorkspace?: (workspace: string) => void | Promise<void>;
  readonly permissionMode?: MaybeCodePermissionMode;
  readonly delegationNotifications?: boolean;
  readonly catalog: SessionCatalog;
  readonly sessionId?: string;
  readonly autoResume?: boolean;
  readonly modelProfiles?: readonly MaybeCodeModelProfile[];
  readonly createModelConfiguration?: (
    profile: string,
    runtimeOptions?: Readonly<Record<string, unknown>>,
  ) => MaybeCodeModelConfiguration | Promise<MaybeCodeModelConfiguration>;
  readonly resolveModelCapabilities?: (
    profile: string,
    options?: { readonly refresh?: boolean },
  ) => Promise<ModelCapabilities>;
  readonly persistDefaultModel?: (profile: string) => Promise<void>;
  readonly mcp?: Pick<McpClientPool, "events" | "status"> &
    Partial<Omit<McpClientPool, "events" | "status" | "tools" | "close">>;
  readonly closeOwnedResources?: () => void | Promise<void>;
}

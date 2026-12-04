import type { AgentWorkspace } from "@sortedyuan/may";
import type { ProjectGitWorkspace } from "@sortedyuan/git-workspace";
import type { MaybeCodeApplication } from "./application.js";
import type { MaybeCodeCompactionSelection } from "./controller.js";
import type { MaybeCodeProductEvent, MaybeCodeRun, MaybeCodeSessionEvent } from "./events.js";
import type { MaybeCodeWorkspaceOptions } from "./workspace-options.js";

export type ActiveWorkspaceOptions = Omit<MaybeCodeWorkspaceOptions, "sessionId" | "autoResume">;

export interface WorkspaceState {
  options: ActiveWorkspaceOptions;
  readonly rootWorkspace: string;
  readonly git: Map<string, ProjectGitWorkspace>;
  readonly createdSessions: Map<string, string>;
}

export type BaseWorkspace = AgentWorkspace<
  MaybeCodeSessionEvent,
  MaybeCodeProductEvent,
  MaybeCodeCompactionSelection,
  MaybeCodeRun,
  MaybeCodeApplication
>;

import type { ContextCompactionStrategy } from "../context/index.js";
import type { SessionCatalog, SessionEvent, SessionStore, SessionSummary } from "../session/index.js";
import type { AgentController } from "./controller.js";
import type { AgentApplicationEvent, AgentWorkspaceEvent } from "./events.js";
import type { AgentApplicationFork } from "./options.js";

/** @experimental */
export interface AgentApplicationSelection {
  readonly sessionId?: string;
  readonly resume: boolean;
  readonly fork?: AgentApplicationFork;
  readonly workspace?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** @experimental */
export type SessionSummaryFactory = (
  history: readonly SessionEvent[],
) => Pick<SessionSummary, "title" | "preview" | "turnCount">;

/** @experimental */
export interface AgentWorkspaceOptions<
  ApplicationEvent = AgentApplicationEvent,
  CompactionSelection = ContextCompactionStrategy,
  Application extends AgentController<ApplicationEvent, CompactionSelection> = AgentController<
    ApplicationEvent,
    CompactionSelection
  >,
> {
  readonly workspace: string;
  readonly workspacePaths?: () => readonly string[] | Promise<readonly string[]>;
  readonly store: SessionStore;
  readonly catalog: SessionCatalog;
  readonly openApplication: (selection: AgentApplicationSelection) => Application | Promise<Application>;
  readonly sessionId?: string;
  /** Resume the latest non-empty workspace session when no id is given. */
  readonly autoResume?: boolean;
  readonly summarizeSession?: SessionSummaryFactory;
  readonly now?: () => number;
  readonly isDroppableEvent?: (event: AgentWorkspaceEvent<ApplicationEvent, unknown>) => boolean;
}

/** @experimental */
export interface AgentApplicationTransitionOptions<Application, ExtensionEvent> {
  /** Defaults to true; model/config transitions should preserve the session. */
  readonly preserveSession?: boolean;
  readonly event?: ExtensionEvent;
  readonly createEvent?: (application: Application) => ExtensionEvent;
}

/** @experimental */
export interface AgentStateTransitionOptions {
  /** Defaults to true. Set false for state that cannot affect an active run. */
  readonly requireIdle?: boolean;
  readonly activeOperationMessage?: string;
}

import { omitUndefined } from "../core/index.js";
import {
  latestSession,
  readSessionBranchPositions,
  type SessionCatalog,
  type SessionEvent,
  type SessionStore,
} from "../session/index.js";
import type { AgentApplicationSelection } from "./workspace-options.js";

interface WorkspaceSession {
  readonly sessionId: string;
  history(): Promise<readonly SessionEvent[]>;
  close(): Promise<void>;
}

type OpenSession<Application> = (selection: AgentApplicationSelection) => Application | Promise<Application>;

export async function openInitialWorkspaceSession<Application extends WorkspaceSession>(options: {
  readonly sessionId?: string;
  readonly autoResume?: boolean;
  readonly workspace: string;
  readonly workspacePaths?: () => readonly string[] | Promise<readonly string[]>;
  readonly store: SessionStore;
  readonly catalog: SessionCatalog;
  readonly openApplication: OpenSession<Application>;
}): Promise<{ application: Application; workspace: string; resumed: boolean }> {
  let sessionId = options.sessionId;
  if (sessionId === undefined && options.autoResume === true) {
    sessionId = (await latestSession(options.catalog, options.workspace))?.id;
    if (sessionId !== undefined && (await options.store.read(sessionId)).length === 0) {
      sessionId = undefined;
    }
  }
  const resumed = sessionId !== undefined;
  const paths = new Set([options.workspace, ...((await options.workspacePaths?.()) ?? [])]);
  const summaries =
    sessionId === undefined ? [] : (await Promise.all([...paths].map((path) => options.catalog.list(path)))).flat();
  const workspace = summaries.find((summary) => summary.id === sessionId)?.workspace ?? options.workspace;
  const application = await options.openApplication(omitUndefined({ sessionId, resume: resumed, workspace }));
  if (sessionId !== undefined) await validateResumedSession(application, sessionId);
  return { application, workspace, resumed };
}

export async function validateResumedSession(application: WorkspaceSession, sessionId: string): Promise<void> {
  if (application.sessionId === sessionId) return;
  await application.close();
  throw new Error(`Application resumed unexpected session "${application.sessionId}"; expected "${sessionId}"`);
}

export async function openForkedWorkspaceSession<Application extends WorkspaceSession>(options: {
  readonly sourceId: string;
  readonly positionSeq: number;
  readonly workspace: string;
  readonly metadata: Readonly<Record<string, unknown>> | undefined;
  readonly store: SessionStore;
  readonly openApplication: OpenSession<Application>;
  readonly record: (application: Application, workspace: string) => Promise<void>;
}): Promise<Application> {
  const { sourceId, positionSeq, store, workspace, metadata } = options;
  if (store.inspect === undefined) throw new Error("Session forking requires read-only store inspection");
  const position = readSessionBranchPositions(await store.inspect(sourceId)).find(
    (value) => value.positionSeq === positionSeq,
  );
  if (position === undefined || !position.available)
    throw new Error(position?.reason ?? "Selected history position has no recoverable state");
  const next = await options.openApplication(
    omitUndefined({ resume: false, fork: { sessionId: sourceId, positionSeq }, workspace, metadata }),
  );
  if (next.sessionId === sourceId) {
    await next.close();
    throw new Error("Forked Session must have an independent identity");
  }
  try {
    const forked = (await next.history())[0];
    if (
      forked?.type !== "session.created" ||
      forked.fork?.sessionId !== sourceId ||
      forked.fork.positionSeq !== positionSeq
    ) {
      throw new Error("Application did not restore the selected Session branch position");
    }
  } catch (error) {
    await next.close();
    throw error;
  }
  try {
    await options.record(next, workspace);
  } catch (error) {
    try {
      await next.close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Forked Session "${next.sessionId}" catalog persistence and cleanup failed`,
        { cause: error },
      );
    }
    throw new Error(
      `Forked Session "${next.sessionId}" could not be recorded in the catalog; its history is preserved`,
      { cause: error },
    );
  }
  return next;
}

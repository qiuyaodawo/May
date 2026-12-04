import { AsyncStateSerializer, omitUndefined } from "../core/index.js";
import type { SessionCatalog, SessionEvent, SessionStore, SessionSummary } from "../session/index.js";
import type { AgentRun } from "./events.js";
import type { SessionSummaryFactory } from "./workspace-options.js";

interface CatalogSession {
  readonly sessionId: string;
  history(): Promise<readonly SessionEvent[]>;
}

export class SessionCatalogSync {
  private readonly records = new AsyncStateSerializer();
  private readonly pendingRuns = new Set<Promise<void>>();

  constructor(
    private readonly catalog: SessionCatalog,
    private readonly workspacePaths: (() => readonly string[] | Promise<readonly string[]>) | undefined,
    private readonly summarize: SessionSummaryFactory = summarizeSessionHistory,
    private readonly now = Date.now,
  ) {}

  record(application: CatalogSession, workspace: string): Promise<void> {
    return this.records.run(async () => {
      const history = await application.history();
      const createdAt = history[0]?.timestamp ?? this.now();
      await this.catalog.record({
        id: application.sessionId,
        workspace,
        createdAt,
        lastUsedAt: this.now(),
        ...this.summarize(history),
      });
    });
  }

  async list(workspace: string): Promise<readonly SessionSummary[]> {
    const paths = new Set([workspace, ...((await this.workspacePaths?.()) ?? [])]);
    const sessions = (await Promise.all([...paths].map((path) => this.catalog.list(path)))).flat();
    return [...new Map(sessions.map((session) => [session.id, session])).values()].sort(
      (a, b) => b.lastUsedAt - a.lastUsedAt,
    );
  }

  async rename(workspace: string, sessionId: string, title: string): Promise<void> {
    const normalized = title.replace(/\s+/gu, " ").trim();
    if (normalized === "") throw new Error("Session title cannot be empty");
    const rename = this.catalog.rename;
    if (rename === undefined) throw new Error("The active session catalog does not support renaming");
    const summary = (await this.list(workspace)).find((session) => session.id === sessionId);
    if (summary === undefined || !(await rename.call(this.catalog, sessionId, summary.workspace, normalized))) {
      throw new Error(`Session "${sessionId}" does not exist`);
    }
  }

  async remove(workspace: string, store: SessionStore, sessionId: string): Promise<boolean> {
    const removeHistory = store.delete;
    const removeCatalog = this.catalog.remove;
    if (removeHistory === undefined) throw new Error("The active session store does not support deletion");
    if (removeCatalog === undefined) throw new Error("The active session catalog does not support deletion");
    const summary = (await this.list(workspace)).find((session) => session.id === sessionId);
    if (summary === undefined) return false;
    const historyRemoved = await removeHistory.call(store, sessionId);
    const catalogRemoved = await removeCatalog.call(this.catalog, sessionId, summary.workspace);
    return historyRemoved || catalogRemoved;
  }

  track<Run extends AgentRun>(run: Run, record: () => Promise<void>): Run {
    const result = run.result.then(
      async (value) => {
        await record();
        return value;
      },
      async (error: unknown) => {
        try {
          await record();
        } catch (recordError) {
          throw new AggregateError([error, recordError], "Run and session catalog recording both failed", {
            cause: error,
          });
        }
        throw error;
      },
    );
    const tracked = result.then(
      () => undefined,
      () => undefined,
    );
    this.pendingRuns.add(tracked);
    const cleanup = () => {
      this.pendingRuns.delete(tracked);
    };
    void tracked.then(cleanup, cleanup);
    void result.catch(() => undefined);
    return { ...run, result } as Run;
  }

  async close(): Promise<void> {
    await Promise.allSettled([...this.pendingRuns]);
    await this.records.close();
  }
}

/** Default catalog projection shared by conversational Agent products.
 * @experimental
 */
export function summarizeSessionHistory(
  history: readonly SessionEvent[],
): Pick<SessionSummary, "title" | "preview" | "turnCount"> {
  const messages = history.flatMap((event) => {
    if (event.type !== "input.submitted" && event.type !== "assistant.completed") {
      return [];
    }
    const text = event.message.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("")
      .replace(/\s+/gu, " ")
      .trim();
    return text === "" ? [] : [text];
  });
  const firstInput = history.find((event) => event.type === "input.submitted");
  const title =
    firstInput?.type === "input.submitted"
      ? firstInput.message.content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("")
          .replace(/\s+/gu, " ")
          .trim()
      : "";
  const preview = messages.at(-1);
  const turnCount = history.filter((event) => event.type === "input.submitted").length;
  return omitUndefined({
    title: title === "" ? undefined : truncate(title, 80),
    preview: preview === undefined ? undefined : truncate(preview, 180),
    turnCount,
  });
}

function truncate(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

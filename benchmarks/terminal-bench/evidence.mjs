const hardReasons = new Set([
  "MAX_STEPS_EXCEEDED",
  "RUN_BUDGET_EXCEEDED",
  "SHARED_BUDGET_INSUFFICIENT",
  "SHARED_BUDGET_EXHAUSTED",
  "SHARED_BUDGET_STORAGE_FULL",
]);

const hard = (run) => hardReasons.has(run.reason) || run.limit !== undefined;
const limited = (run) => hard(run) || run.status === "limited";

// One task may resume across several Runs. Only count the task once, including graph entries with no Run.
export function taskEvidence(usage) {
  if (!usage?.runs) return null;
  const tasks = new Map(usage.coordination?.tasks?.map((task) => [task.id, { ...task, runs: [] }]));
  const dispatch = new Map();
  let deferred = 0,
    rejected = 0;
  for (const run of usage.runs) {
    if (!run.taskId) continue;
    if (!tasks.has(run.taskId)) tasks.set(run.taskId, { id: run.taskId, runs: [] });
    tasks.get(run.taskId).runs.push(run);
    for (const item of run.partial ?? []) {
      if (item.tool !== "delegate_tasks") continue;
      deferred += item.deferred?.length ?? 0;
      rejected += item.rejected?.length ?? 0;
      for (const id of item.tasks) {
        if (item.timestamp !== undefined) dispatch.set(id, item.timestamp);
        if (!tasks.has(id)) tasks.set(id, { id, runs: [] });
      }
    }
  }
  const children = [];
  for (const { runs, id, ...graph } of tasks.values()) {
    if (id === "request") continue;
    const first = runs[0];
    const last = runs.at(-1);
    const delta = first?.startedAt - dispatch.get(id);
    const ledger = usage.coordination?.ledger;
    const sum = (key) => (runs.length ? runs.reduce((count, run) => count + run[key], 0) : null);
    const settled = sum("calls");
    const reservations = ledger ? (Object.hasOwn(ledger.byTask, id) ? ledger.byTask[id] : 0) : null;
    const status = graph.status ?? last?.status ?? "unobserved";
    const submission = graph.partial ? "partial" : last?.submission;
    children.push({
      id,
      ...graph,
      status,
      outcome:
        submission === "partial"
          ? "partial"
          : graph.limitedBy || limited(last ?? {})
            ? "limited"
            : submission === "complete"
              ? "completed"
              : status,
      submission,
      limited: Boolean(graph.limitedBy || runs.some(limited)),
      hardLimited: runs.some(hard),
      runs: runs.length,
      dispatchToRunMs: delta >= 0 ? delta : null,
      attempts: sum("attempts"),
      completedCalls: settled,
      reservations,
      reason: graph.limitedBy ?? last?.reason ?? null,
    });
  }
  const delays = children.map((task) => task.dispatchToRunMs).filter(Number.isFinite);
  const measured = children.filter((task) => task.completedCalls !== null);
  return {
    children,
    deferred,
    rejected,
    partialSubmissions: usage.runs.filter((run) => run.submission === "partial").length,
    completeSubmissions: usage.runs.filter((run) => run.submission === "complete").length,
    childTasks: children.length,
    limitedChildren: children.filter((task) => task.limited).length,
    partialChildren: children.filter((task) => task.submission === "partial").length,
    submittedChildren: children.filter((task) => task.submission === "complete").length,
    zeroCompletedChildren: measured.filter((task) => task.completedCalls === 0).length,
    childrenWithRun: measured.length,
    zeroReservationChildren: usage.coordination?.ledger
      ? children.filter((task) => task.reservations === 0).length
      : null,
    delaysMeasured: delays.length,
    maxDispatchToRunMs: delays.length ? Math.max(...delays) : null,
  };
}

export function limitsObserved({ stopReason, error, usage, requests }) {
  const runs = usage?.runs ?? [];
  const blocked = (requests?.blocked ?? 0) > 0;
  const hardLimited =
    blocked ||
    stopReason === "max_turn_requests" ||
    error === "AgentTimeoutError" ||
    usage?.coordination?.deadlineExceeded === true ||
    Boolean(usage?.events["run.budget.exceeded"]) ||
    runs.some(hard);
  const tasks = usage?.coordination?.tasks ?? [];
  const childLimited =
    runs.some((run) => run.taskId && run.taskId !== "request" && limited(run)) ||
    tasks.some((task) => task.id !== "request" && task.limitedBy);
  const partial =
    tasks.some((task) => task.partial) || runs.some((run) => run.submission === "partial" || run.status === "partial");
  return {
    hardLimited,
    childLimited,
    partial,
    limited: hardLimited || childLimited || runs.some(limited),
  };
}

export function reconcile({ requests, usage }) {
  const ledger = usage?.coordination?.ledger;
  const count = (event) => (usage ? (usage.events[event] ?? 0) : null);
  const completed = count("model.attempt.completed");
  const started = count("model.attempt.started");
  return {
    attemptsStarted: started,
    attemptsCompleted: completed,
    attemptsFailed: count("model.attempt.failed"),
    reservations: ledger?.calls ?? null,
    requested: requests.requested,
    forwarded: requests.forwarded,
    blocked: requests.blocked,
    otherRejected: requests.requested - requests.forwarded - requests.blocked,
    forwardedMinusCompleted: usage ? requests.forwarded - completed : null,
    forwardedMinusReserved: ledger ? requests.forwarded - ledger.calls : null,
    matched: usage
      ? started === completed &&
        completed === requests.forwarded &&
        (!ledger || (ledger.calls === completed && ledger.settled === completed))
      : null,
  };
}

const groups = ["A", "B", "C", "D", "E"];

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function measure(trials, key) {
  const values = trials
    .map((trial) => trial.metrics[key])
    .filter((metric) => metric.complete && Number.isFinite(metric.value));
  return { count: values.length, mean: mean(values.map((metric) => metric.value)) };
}

function summarizeVariant(report, variant, caseId) {
  const outcomes = caseId === undefined ? variant : variant.cases.find((item) => item.caseId === caseId);
  const trials = report.trials.filter(
    ({ trial }) => trial.variantId === variant.variantId && (caseId === undefined || trial.caseId === caseId),
  );
  const observations = trials.flatMap(({ execution }) => execution?.output?.collaboration ?? []);
  return {
    planned: outcomes.planned,
    finished: trials.filter((trial) => trial.endedAt !== undefined).length,
    successful: outcomes.successful,
    successRate: outcomes.successRate,
    observedGraphs: observations.length,
    delegationRate: mean(observations.map(({ children }) => Number(children > 0))),
    meanChildren: mean(observations.map(({ children }) => children)),
    meanMessages: mean(observations.map(({ messages }) => messages.length)),
    meanDelivered: mean(
      observations.map(({ messages }) => messages.filter((message) => message.deliveredTurn !== null).length),
    ),
    meanRepeatedReads: mean(observations.map(({ reads }) => reads.length - new Set(reads).size)),
    modelCalls: measure(trials, "modelCalls"),
    toolCalls: measure(trials, "toolCalls"),
    totalTokens: measure(trials, "totalTokens"),
    durationMs: measure(trials, "durationMs"),
  };
}

function byGroup(report, caseId) {
  const variants = Object.fromEntries(
    report.variants.map((variant) => [variant.variantId, summarizeVariant(report, variant, caseId)]),
  );
  const [a, b, c, d, e] = groups.map((id) => variants[id].successRate);
  const complete = groups.every((id) => variants[id].finished === variants[id].planned);
  return {
    variants,
    successRateDifferences: complete
      ? {
          "B-A": b - a,
          "C-B": c - b,
          "D-B": d - b,
          "E-C": e - c,
          "E-D": e - d,
          "(E-D)-(C-B)": e - d - (c - b),
        }
      : null,
  };
}

export function summarizeCollaboration(report) {
  if (
    report.schemaVersion !== 1 ||
    report.variants.length !== groups.length ||
    !groups.every((id) => report.variants.some((variant) => variant.variantId === id)) ||
    report.plan.experiment.variants.some((variant) => variant.execution.id !== "collaboration")
  ) {
    throw new Error("Expected a collaboration report with variants A through E");
  }
  return {
    experimentId: report.experimentId,
    overall: byGroup(report),
    cases: Object.fromEntries(report.variants[0].cases.map(({ caseId }) => [caseId, byGroup(report, caseId)])),
  };
}

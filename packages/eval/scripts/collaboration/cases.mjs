import { isDeepStrictEqual } from "node:util";

// Only the fixture directory is visible through read. Answers stay in the host.
const questions = [
  {
    id: "boundary",
    files: ["billing.mjs"],
    task: "Evaluate charge for 14 and 15 units. Return an array of the two amounts.",
    expected: [38, 32],
  },
  {
    id: "independent",
    files: ["queue.mjs", "retry.mjs", "billing.mjs"],
    task:
      "Evaluate drain(7, [6, 5, -4, 6, -2]), schedule([500, 503, 429, 500, 204, 500]) and charge(23). " +
      "Return the three results under keys queue, waits and cost respectively.",
    expected: { queue: { pending: 5, dropped: 6 }, waits: [25, 50, 100, 200], cost: 45 },
  },
  {
    id: "sequential",
    files: ["retry.mjs", "queue.mjs", "billing.mjs"],
    task:
      "Start with schedule([503, 503, 429, 503, 200]). For each wait w append two events, w / 5 then -3. " +
      "Run drain(12, events), then charge its dropped count. Return the dropped count and cost as [dropped, cost].",
    expected: [54, 95],
  },
  {
    id: "contract",
    files: ["producer.mjs", "consumer.mjs"],
    task:
      "Investigate the round-trip failure for readings [3, 3, 2, 1, 1]. Return an object with packets from encode, " +
      "actual from decode(packets), and correctedPackets that restore the original readings when passed into decode. " +
      "Use one corrected packet per run in input order.",
    expected: {
      packets: [
        [2, 3],
        [1, 2],
        [2, 1],
      ],
      actual: [2, 2, 2, 1, 1, 2],
      correctedPackets: [
        [3, 2],
        [2, 1],
        [1, 2],
      ],
    },
  },
];

export const cases = questions.map(({ id, files, task }) => ({
  id,
  version: "1",
  description: task,
  input: [
    {
      role: "user",
      content: [{ type: "text", text: `Read ${files.join(", ")}. ${task} Reply with only JSON, without Markdown.` }],
    },
  ],
  environment: { id: "local-directory", version: "1" },
  evaluators: [{ id: "code-review", version: "1", required: true }],
  limits: {
    prepareTimeoutMs: 30_000,
    executionTimeoutMs: 210_000,
    evaluationTimeoutMs: 30_000,
    cleanupTimeoutMs: 30_000,
    runBudget: { maxDurationMs: 180_000, maxSteps: 20, maxModelCalls: 20, maxToolCalls: 32 },
  },
}));

export const reviewer = {
  id: "code-review",
  version: "1",
  async evaluate({ trial, execution }) {
    const { files, expected } = questions.find(({ id }) => id === trial.caseId);
    const { text, collaboration } = execution.output;
    let answer;
    try {
      answer = JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    const checks = [
      { id: "source-reads", verdict: files.every((file) => collaboration.reads.includes(file)) ? "passed" : "failed" },
      { id: "answer", verdict: isDeepStrictEqual(answer, expected) ? "passed" : "failed" },
    ];
    return { verdict: checks.every((check) => check.verdict === "passed") ? "passed" : "failed", checks, evidence: [] };
  },
};

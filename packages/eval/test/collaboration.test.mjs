import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import { EvalRunner } from "@sortedyuan/eval";
import { FileEvalStore } from "@sortedyuan/eval/file-store";
import { createCollaborationSuite } from "../scripts/collaboration/experiment.mjs";
import { summarizeCollaboration } from "../scripts/collaboration/summary.mjs";
import { cases, reviewer } from "../scripts/collaboration/cases.mjs";
import { charge } from "../scripts/collaboration/fixture/billing.mjs";
import { decode } from "../scripts/collaboration/fixture/consumer.mjs";
import { encode } from "../scripts/collaboration/fixture/producer.mjs";
import { drain } from "../scripts/collaboration/fixture/queue.mjs";
import { schedule } from "../scripts/collaboration/fixture/retry.mjs";

const waits = schedule([503, 503, 429, 503, 200]);
const { dropped } = drain(
  12,
  waits.flatMap((wait) => [wait / 5, -3]),
);
const packets = encode([3, 3, 2, 1, 1]);
const answers = {
  boundary: [charge(14), charge(15)],
  independent: {
    queue: drain(7, [6, 5, -4, 6, -2]),
    waits: schedule([500, 503, 429, 500, 204, 500]),
    cost: charge(23),
  },
  sequential: [dropped, charge(dropped)],
  contract: { packets, actual: decode(packets), correctedPackets: packets.map(([count, value]) => [value, count]) },
};
const read = (path) => ({ id: path, name: "read", input: { path } });
const answer = (value) => ({ role: "assistant", content: [{ type: "text", text: JSON.stringify(value) }] });
const call = (...toolCalls) => ({ role: "assistant", content: [], toolCalls });

function respond({ messages, tools }) {
  const users = messages.filter(({ role }) => role === "user");
  const prompt = users[0].content[0].text;
  const used = (name) => messages.some((message) => message.toolCalls?.some((tool) => tool.name === name));
  const available = (name) => tools.some((tool) => tool.name === name);
  if (prompt === "sender") {
    if (!used("read")) return call(read("queue.mjs"));
    if (available("send_message") && !used("send_message")) {
      return call({ id: "send", name: "send_message", input: { toTaskId: "receiver", text: "Queue reviewed" } });
    }
    return answer("done");
  }
  if (prompt === "receiver") {
    if (available("wait_for_messages") && !JSON.stringify(users).includes("Queue reviewed")) {
      return call({ id: "wait", name: "wait_for_messages", input: {} });
    }
    if (!used("read")) return call(read("retry.mjs"), read("billing.mjs"));
    return answer("done");
  }
  const item = cases.find((entry) => entry.input[0].content[0].text === prompt);
  if (users.length > 1 || used("read")) return answer(answers[item.id]);
  if (item.id === "independent" && available("delegate_tasks")) {
    const tasks = ["receiver", "sender"].map((id) => ({ id, agent: "worker", input: id, files: [] }));
    return call({ id: "delegate", name: "delegate_tasks", input: { tasks } });
  }
  return call(...prompt.match(/\w+\.mjs/gu).map(read));
}

test("five collaboration variants use the real task graph, read tool, peer protocol and shared trial budget", async (t) => {
  const directory = await createTestDirectory(t, "eval-collaboration");
  const observed = [];
  const { experiment, registry } = createCollaborationSuite({
    id: "offline",
    rootDirectory: join(directory, "workspaces"),
    modelId: "scripted",
    repetitions: 1,
    createModel() {
      const requests = [];
      observed.push(requests);
      return {
        async *stream(request) {
          requests.push(request);
          yield {
            type: "response.completed",
            message: respond(request),
            usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 },
          };
        },
      };
    },
  });
  const store = new FileEvalStore({ directory: join(directory, "results") });
  const report = await new EvalRunner({ registry, store }).run(experiment);
  assert.equal(report.recorded, 20);
  const summary = summarizeCollaboration(report);
  assert.equal(summary.overall.variants.A.delegationRate, 0);
  assert.equal(summary.overall.variants.B.delegationRate, 0.25);
  assert.equal(summary.cases.independent.variants.E.meanDelivered, 1);
  assert.equal(summary.cases.independent.variants.C.meanMessages, 0);
  assert.equal(summary.overall.variants.E.totalTokens.count, 4);
  assert.equal(summary.overall.successRateDifferences["(E-D)-(C-B)"], 0);
  const partial = summarizeCollaboration({ ...report, trials: report.trials.slice(1) });
  assert.equal(partial.overall.successRateDifferences, null);
  assert.throws(() => summarizeCollaboration({ ...report, variants: [] }), /variants A through E/u);
  assert.deepEqual(
    report.variants.map((item) => item.variantId),
    ["A", "B", "C", "D", "E"],
  );
  for (const state of report.trials) {
    const { variantId, caseId, ordinal } = state.trial;
    const detail = JSON.stringify([state.trial, state.errors, state.execution?.reason, state.evaluations]);
    assert.equal(state.taskVerdict, "passed", detail);
    assert.equal(state.infrastructureStatus, "ready", detail);
    const requests = observed[ordinal];
    const root = requests[0];
    const guidance = root.messages[0].content[0].text;
    const delegated = variantId !== "A" && caseId === "independent";
    const peers = ["D", "E"].includes(variantId);
    assert.equal(
      root.tools.some((tool) => tool.name === "delegate_tasks"),
      variantId !== "A",
    );
    assert.equal(guidance.includes("Choosing how to collaborate"), ["C", "E"].includes(variantId));
    assert.equal(
      requests.some((request) => request.tools.some((tool) => tool.name === "send_message")),
      delegated && peers,
    );
    const { children, messages, reads } = state.execution.output.collaboration;
    assert.equal(children, delegated ? 2 : 0);
    assert.equal(messages.length, delegated && peers ? 1 : 0);
    if (messages.length) assert.notEqual(messages[0].deliveredTurn, null);
    assert.equal(state.metrics.modelCalls.value, requests.length);
    const wait = requests.some((request) =>
      request.messages.some((message) => message.toolCalls?.some((tool) => tool.name === "wait_for_messages")),
    );
    assert.equal(state.metrics.toolCalls.value, reads.length + Number(delegated) + messages.length + Number(wait));
  }
});

test("collaboration grading rejects an unsupported answer and malformed output", async () => {
  for (const [text, reads] of [
    ["[38,32]", []],
    ["[38,33]", ["billing.mjs"]],
    ["not JSON", ["billing.mjs"]],
  ]) {
    const result = await reviewer.evaluate({
      trial: { caseId: "boundary" },
      execution: { output: { text, collaboration: { reads } } },
    });
    assert.equal(result.verdict, "failed");
  }
});

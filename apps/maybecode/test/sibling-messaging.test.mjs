import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { resolveSubagentConfiguration } from "@sortedyuan/coordination/delegation";
import { InMemorySessionCatalog, InMemorySessionStore } from "@sortedyuan/may/session";
import { MaybeCodeWorkspace } from "../dist/workspace.js";
import { readMaybeCodeSettings } from "../dist/settings.js";
import { assistantMessage, collectEvents, temporaryDirectory } from "./fixtures/application.mjs";

function call(name, input) {
  return { ...assistantMessage(""), toolCalls: [{ id: `call-${name}`, name, input }] };
}

async function runSiblings(t, settings, respond) {
  const workspace = await temporaryDirectory(t);
  const requests = [];
  const app = await MaybeCodeWorkspace.open({
    workspace,
    git: false,
    autoResume: false,
    store: new InMemorySessionStore(),
    catalog: new InMemorySessionCatalog(),
    requestRecording: "off",
    subagents: {
      dataDirectory: join(workspace, "delegation"),
      configuration: resolveSubagentConfiguration({ ...settings, limits: { maxConcurrent: 1, ...settings.limits } }),
    },
    model: {
      async *stream(request) {
        requests.push(request);
        yield {
          type: "response.completed",
          message: respond(requests.length),
          usage: { inputTokens: 30, outputTokens: 10, totalTokens: 40 },
        };
      },
    },
  });
  const events = [];
  const reader = collectEvents(app, events, "deny");
  t.after(async () => {
    await app.close();
    await reader;
  });
  await (
    await app.submit({ input: "Investigate the interface" })
  ).result;
  const tasks = app.delegation.getState().tasks;
  assert.deepEqual(
    tasks.map((task) => task.status),
    ["completed", "completed", "completed"],
  );
  return requests;
}

const delegate = call("delegate_tasks", {
  tasks: [
    { id: "consumer", agent: "worker", input: "Check expected type", files: [] },
    { id: "producer", agent: "worker", input: "Inspect private producer brief", files: [] },
  ],
});

test("ordinary workers exchange evidence across a yield with a single execution slot", async (t) => {
  const replies = [
    delegate,
    call("wait_for_messages", {}),
    call("send_message", { toTaskId: "consumer", text: "type=number" }),
    assistantMessage("Inspected the producer"),
    assistantMessage("Consumer checked the type"),
    assistantMessage("Integrated both reports"),
  ];
  const requests = await runSiblings(t, {}, (step) => replies[step - 1]);
  assert.equal(requests.length, replies.length);
  const [parent, consumer, producer, , resumed, final] = requests;
  assert.match(parent.messages[0].content[0].text, /Choosing how to collaborate/u);
  assert.ok(!parent.tools.some((tool) => tool.name === "send_message"));
  assert.match(consumer.messages[0].content[0].text, /producer \(worker\)/u);
  assert.doesNotMatch(JSON.stringify(consumer.messages), /private producer brief/u);
  assert.ok(producer.tools.some((tool) => tool.name === "send_message"));
  assert.ok(consumer.tools.some((tool) => tool.name === "wait_for_messages"));
  assert.match(JSON.stringify(resumed.messages.at(-1)), /"fromTaskId":"producer","text":"type=number"/u);
  assert.match(JSON.stringify(final.messages.at(-1)), /Consumer checked the type/u);
  assert.doesNotMatch(JSON.stringify(final.messages.at(-1)), /type=number/u);
});

test("workers at the depth limit can exchange evidence, submit a stage and resume within one budget", async (t) => {
  const replies = [
    delegate,
    call("wait_for_messages", {}),
    call("send_message", { toTaskId: "consumer", text: "type=number" }),
    assistantMessage("Producer checked"),
    call("submit_result", { summary: "Type identified", partial: true }),
    call("continue_delegated_task", { taskId: "consumer", input: "Verify the conversion" }),
    assistantMessage("Conversion verified"),
    assistantMessage("Integrated"),
  ];
  const requests = await runSiblings(
    t,
    {
      limits: { maxDepth: 2 },
      maxModelCalls: replies.length,
      scheduling: { waitPolicy: "batch", strategy: "independent" },
      defaultBudget: { softModelCalls: 4 },
    },
    (step) => replies[step - 1],
  );
  assert.equal(requests.length, replies.length);
  const [parent, consumer, producer, , resumed, review, continued, final] = requests;
  assert.match(parent.messages[0].content[0].text, /Split only independent deliverables/u);
  for (const request of [consumer, producer]) {
    const names = request.tools.map((tool) => tool.name);
    assert.equal(names.filter((name) => name === "send_message").length, 1);
    assert.ok(names.includes("wait_for_messages") && names.includes("submit_result"));
    assert.ok(!names.includes("delegate_tasks"));
  }
  assert.match(JSON.stringify(resumed.messages), /"fromTaskId":"producer","text":"type=number"/u);
  assert.match(JSON.stringify(review.messages), /Type identified/u);
  assert.match(JSON.stringify(continued.messages), /"nextStage":"Verify the conversion"/u);
  assert.doesNotMatch(JSON.stringify(continued.messages), /wait ended without a reply/u);
  assert.match(JSON.stringify(final.messages), /Conversion verified/u);
});

test("custom roles and baseline guidance can run without peer tools", async (t) => {
  const requests = await runSiblings(t, { guidance: "baseline", roles: { worker: { tools: ["read"] } } }, (step) =>
    step === 1 ? delegate : assistantMessage("Done"),
  );
  assert.equal(requests.length, 4);
  for (const request of requests) {
    assert.doesNotMatch(request.messages[0].content[0].text, /Choosing how to collaborate|Peer messages/u);
    assert.ok(!request.tools.some((tool) => ["send_message", "wait_for_messages"].includes(tool.name)));
  }
});

test("staged parents can address their own queued children when sibling messaging is disabled", async (t) => {
  const replies = [
    call("delegate_tasks", { ...delegate.toolCalls[0].input, background: true }),
    call("send_message", { toTaskId: "consumer", text: "check the fallback" }),
    call("wait_for_delegated_tasks", { taskIds: ["consumer", "producer"] }),
    assistantMessage("Fallback checked"),
    assistantMessage("Producer checked"),
    assistantMessage("Integrated"),
  ];
  const requests = await runSiblings(
    t,
    {
      background: true,
      scheduling: { waitPolicy: "all" },
      roles: { worker: { messaging: false } },
    },
    (step) => replies[step - 1],
  );
  const [, parent, , consumer, producer] = requests;
  assert.ok(parent.tools.some((tool) => tool.name === "send_message"));
  assert.ok(!parent.tools.some((tool) => tool.name === "wait_for_messages"));
  for (const child of [consumer, producer]) {
    assert.ok(!child.tools.some((tool) => ["send_message", "wait_for_messages"].includes(tool.name)));
  }
  assert.match(JSON.stringify(consumer.messages), /"fromTaskId":"request","text":"check the fallback"/u);
  assert.doesNotMatch(JSON.stringify(producer.messages), /check the fallback/u);
});

test("role grants exclude a sibling from discovery, sending and waiting for a reply", async (t) => {
  const assignments = call("delegate_tasks", {
    tasks: [
      { id: "reader", agent: "worker", input: "Read the producer" },
      { id: "isolated", agent: "reviewer", input: "Review independently" },
    ],
  });
  const replies = [
    assignments,
    call("send_message", { toTaskId: "isolated", text: "private" }),
    call("wait_for_messages", {}),
    assistantMessage("Done"),
    assistantMessage("Done"),
    assistantMessage("Integrated"),
  ];
  const roles = { worker: { messaging: true }, reviewer: { messaging: false } };
  const requests = await runSiblings(t, { roles }, (step) => replies[step - 1]);
  assert.equal(requests.length, replies.length);
  assert.match(requests[1].messages[0].content[0].text, /roles at dispatch: none/u);
  assert.match(JSON.stringify(requests[2].messages.at(-1)), /Message authorization denied/u);
  const children = requests.slice(3, 5);
  const isolated = children.find((request) => !request.tools.some((tool) => tool.name === "send_message"));
  assert.ok(isolated);
  assert.doesNotMatch(JSON.stringify(isolated.messages), /"private"/u);
  assert.ok(children.some((request) => JSON.stringify(request.messages).includes("wait ended without a reply")));
});

test("MaybeCode validates collaboration guidance and messaging independently", () => {
  const read = (guidance, messaging) =>
    readMaybeCodeSettings({
      path: "config.json",
      apps: { maybecode: { subagents: { guidance, roles: { worker: { messaging } } } } },
    }).subagents;
  assert.equal(read("adaptive", false).roles.worker.messaging, false);
  assert.equal(read("baseline", true).guidance, "baseline");
  assert.throws(() => read("auto", false), /guidance/u);
  assert.throws(() => read("baseline", "true"), /messaging/u);
});

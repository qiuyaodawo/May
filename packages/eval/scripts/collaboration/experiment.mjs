import { fileURLToPath } from "node:url";
import { createReadTool } from "@sortedyuan/coding-tools";
import { CoordinationRuntime, InMemoryCoordinationStore, createApplicationAgent } from "@sortedyuan/coordination";
import {
  canMessageSibling,
  delegationInstructions,
  resolveSubagentConfiguration,
  siblingInstructions,
  subagentInstructions,
} from "@sortedyuan/coordination/delegation";
import { EvalRegistry, createLocalDirectoryEnvironment } from "@sortedyuan/eval";
import { createCoordinationExecutionAdapter } from "@sortedyuan/eval/coordination";
import { defineAgent } from "@sortedyuan/may";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { cases, reviewer } from "./cases.mjs";

const variants = [
  { id: "A", delegation: false, messaging: false, guidance: "baseline" },
  { id: "B", delegation: true, messaging: false, guidance: "baseline" },
  { id: "C", delegation: true, messaging: false, guidance: "adaptive" },
  { id: "D", delegation: true, messaging: true, guidance: "baseline" },
  { id: "E", delegation: true, messaging: true, guidance: "adaptive" },
];
const base = "Analyze the supplied JavaScript files in a read-only workspace. Use only the available tools.";

async function createRuntime({ context, tracer, budget }, createModel, reads) {
  const { delegation, messaging, guidance } = context.variant.configuration;
  const { runBudget } = context;
  const configuration = resolveSubagentConfiguration({
    guidance,
    roles: { worker: { tools: ["read"], delegateTo: [], messaging } },
    maxModelCalls: runBudget.maxModelCalls,
    limits: { maxConcurrent: 2, maxDepth: 2, maxTasks: 6, maxDurationMs: runBudget.maxDurationMs },
  });
  const model = budget.wrapModel(createModel());
  const workspace = context.target.workspacePath;
  const read = createReadTool({ cwd: workspace });
  const fileTools = budget.wrapTools([
    {
      ...read,
      async execute(input, call) {
        const result = await read.execute(input, call);
        if (!result.directory) reads.push(result.path);
        return result;
      },
    },
  ]);
  const store = new InMemorySessionStore();
  const agent = (main) =>
    createApplicationAgent({
      version: "1",
      store,
      delegation: main && delegation,
      messaging: !main && messaging,
      definition({ tools, execution }) {
        const instructions = main
          ? [base, delegationInstructions(configuration, delegation)]
          : [
              subagentInstructions({
                base,
                role: configuration.roles[0],
                configuration,
                workspace,
                files: [],
                maxDepthReached: true,
              }),
              siblingInstructions(configuration, execution.task, runtime.snapshot().tasks),
            ];
        return defineAgent({
          model,
          tracer,
          instructions: instructions.filter(Boolean).join("\n\n"),
          tools: [...fileTools, ...budget.wrapTools(tools)],
          permissionPolicy: () => "allow",
          requestRecording: "off",
          runBudget,
        });
      },
    });
  const peers = (sender, recipient) => canMessageSibling(configuration, sender, recipient);
  const runtime = await CoordinationRuntime.create({
    id: context.trial.id,
    store: new InMemoryCoordinationStore(),
    agents: { main: agent(true), worker: agent(false) },
    policy: {
      version: "1",
      authorize: (task) => task.agent === "main" || (delegation && task.agent === "worker"),
      authorizeDelegation: (parent, child) => delegation && parent.agent === "main" && child.agent === "worker",
      authorizeMessage: peers,
      canSendToWaitingTask: peers,
    },
    tasks: [{ id: "main", agent: "main", input: context.case.input[0].content[0].text }],
    limits: { ...configuration.limits, runBudget },
    tracer,
  });
  return runtime;
}

export function createCollaborationSuite({ id, repetitions, modelId, createModel, rootDirectory }) {
  const registry = new EvalRegistry()
    .registerEnvironment(
      createLocalDirectoryEnvironment({
        sourceDirectory: fileURLToPath(new URL("./fixture/", import.meta.url)),
        rootDirectory,
      }),
    )
    .registerEvaluator(reviewer)
    .registerExecution({
      id: "collaboration",
      version: "1",
      async create(context) {
        // Keep each snapshot and its observations local to a single trial.
        let runtime;
        const reads = [];
        const adapter = createCoordinationExecutionAdapter({
          version: "1",
          outputTaskId: "main",
          async create(bindings) {
            runtime = await createRuntime(bindings, createModel, reads);
            return runtime;
          },
        });
        const execution = await adapter.create(context);
        return {
          ...execution,
          async execute(signal) {
            const result = await execution.execute(signal);
            const { tasks, messages = [] } = runtime.snapshot();
            const collaboration = {
              reads,
              children: tasks.length - 1,
              tasks: tasks.map(({ id, parentTaskId, status, turn }) => ({
                id,
                parent: parentTaskId ?? null,
                status,
                turn: turn ?? 0,
              })),
              messages: messages.map(({ fromTaskId, toTaskId, deliveredTurn, text }) => ({
                fromTaskId,
                toTaskId,
                deliveredTurn: deliveredTurn ?? null,
                bytes: Buffer.byteLength(text),
              })),
            };
            return { ...result, output: { ...result.output, collaboration } };
          },
        };
      },
    });
  const experiment = {
    id,
    cases,
    variants: variants.map(({ id, ...flags }) => ({
      id,
      version: "1",
      execution: { id: "collaboration", version: "1" },
      configuration: { ...flags, modelId },
    })),
    repetitions,
    concurrency: 1,
    seed: 42,
    evidencePolicy: { retainContent: true, maxItemBytes: 1_048_576, maxTrialBytes: 8_388_608, maxItems: 128 },
  };
  return { registry, experiment };
}

import { jsonEqual, userMessage, type ContextSnapshot, type Tool } from "../core/index.js";
import { definePlugin, type PluginDefinition } from "../plugin/index.js";
import { services } from "../services/index.js";
import type { ContextController, ManagedContext } from "./index.js";

interface Checkpoint {
  readonly goal: string;
  readonly snapshot: ContextSnapshot;
}

/** @experimental */
export interface ContextCheckpointToolsOptions {
  readonly snapshot: (runId: string) => ContextSnapshot | undefined;
  readonly controller: () => ContextController | undefined;
}

/** @experimental */
export function createContextCheckpointTools(options: ContextCheckpointToolsOptions): readonly Tool[] {
  const checkpoints = new Map<string, Checkpoint>();
  const checkpoint: Tool = {
    name: "context_checkpoint",
    description: "Mark the current point in an investigation with a name and goal.",
    workspaceEffect: "read",
    inputSchema: schema("goal"),
    async execute(input, { runId }) {
      const [name, goal] = argumentsFor(input, "goal");
      const snapshot = options.snapshot(runId);
      if (snapshot === undefined) throw new Error("The active context does not have a checkpointable snapshot");
      if (checkpoints.has(name)) throw new Error(`Context checkpoint already exists: ${name}`);
      checkpoints.set(name, { goal, snapshot: structuredClone(snapshot) });
      return { checkpoint: name, goal };
    },
  };
  const rewind: Tool = {
    name: "context_rewind",
    description:
      "Replace exploratory messages since a named checkpoint with your report. Include findings and next steps.",
    workspaceEffect: "read",
    inputSchema: schema("report"),
    async execute(input, { runId }) {
      const [name, report] = argumentsFor(input, "report");
      const checkpoint = checkpoints.get(name);
      if (checkpoint === undefined) throw new Error(`Unknown context checkpoint: ${name}`);
      const controller = options.controller();
      const snapshot = options.snapshot(runId);
      if (controller?.requestCompaction === undefined || snapshot === undefined) {
        throw new Error("The active context does not support rewinding");
      }
      const prefix = checkpoint.snapshot.messages;
      if (!jsonEqual(prefix, snapshot.messages.slice(0, prefix.length))) {
        throw new Error(`Context checkpoint is no longer in the active history: ${name}`);
      }
      controller.requestCompaction({
        name: "context-rewind",
        compact(current) {
          if (!jsonEqual(prefix, current.messages.slice(0, prefix.length))) {
            throw new Error(`Context changed before rewind: ${name}`);
          }
          return {
            messages: [
              ...prefix,
              ...current.messages.slice(prefix.length).filter((message) => message.role === "user"),
              userMessage(`[Investigation report for ${JSON.stringify(name)}]\nGoal: ${checkpoint.goal}\n${report}`),
            ],
          };
        },
      });
      return { checkpoint: name, scheduled: true };
    },
  };
  return [checkpoint, rewind];
}

/** @experimental */
export function createContextCheckpointPlugin(): PluginDefinition {
  return definePlugin({
    id: "may.context-checkpoint",
    version: "1.0.0",
    scope: "application",
    requires: [{ service: services.contextWrappers }, { service: services.toolSources }],
    setup(context) {
      let tools: readonly Tool[] = [];
      const contribution = { id: context.pluginId, pluginOrder: context.pluginOrder };
      context.defer(context.get(services.toolSources).add(() => tools, contribution));
      context.defer(
        context.get(services.contextWrappers).add(
          (factory) => ({
            async create(options): Promise<ManagedContext> {
              const managed = await factory.create(options);
              let latest: { runId: string; snapshot: ContextSnapshot } | undefined;
              tools = createContextCheckpointTools({
                snapshot: (runId) => (latest?.runId === runId ? latest.snapshot : undefined),
                controller: () => managed.controller,
              });
              return {
                ...managed,
                context: {
                  async snapshot(options) {
                    const snapshot = await managed.context.snapshot(options);
                    if (options?.runId !== undefined) {
                      latest = { runId: options.runId, snapshot: structuredClone(snapshot) };
                    }
                    return snapshot;
                  },
                  append: (messages, options) => managed.context.append(messages, options),
                },
              };
            },
          }),
          contribution,
        ),
      );
    },
  });
}

function schema(field: "goal" | "report") {
  return {
    type: "object",
    additionalProperties: false,
    required: ["name", field],
    properties: { name: { type: "string", maxLength: 120 }, [field]: { type: "string", maxLength: 8_000 } },
  };
}

function argumentsFor(input: unknown, field: "goal" | "report"): readonly [string, string] {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new TypeError("Expected an object");
  const data = input as Record<string, unknown>;
  const text = data[field];
  if (
    typeof data.name !== "string" ||
    data.name.trim() === "" ||
    data.name.length > 120 ||
    typeof text !== "string" ||
    text.trim() === "" ||
    text.length > 8_000
  ) {
    throw new TypeError(`Provide a checkpoint name and a concise ${field}`);
  }
  return [data.name.trim(), text.trim()];
}

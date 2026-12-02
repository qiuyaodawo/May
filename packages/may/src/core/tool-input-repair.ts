import { definePlugin, type PluginDefinition } from "../plugin/index.js";
import { runtimeHooks, type ToolResultHook } from "./hooks.js";
import { jsonEqual } from "./json-equal.js";

/** @experimental */
export interface ToolInputRepairOptions {
  readonly aliases?: Readonly<Record<string, string>>;
}

/** @experimental */
export function createToolInputRepairPlugin(options: ToolInputRepairOptions = {}): PluginDefinition {
  const aliases = new Map(Object.entries(options.aliases ?? {}));
  return definePlugin({
    id: "may.tool-input-repair",
    version: "1.0.0",
    scope: "application",
    requiresHooks: [
      runtimeHooks.toolBefore,
      runtimeHooks.toolResult,
      runtimeHooks.toolFailed,
      runtimeHooks.runEnded,
      runtimeHooks.runFailed,
    ],
    setup(context) {
      const notes = new Map<string, Map<string, string>>();
      const key = (step: number | undefined, id: string) => JSON.stringify([step, id]);
      context.on(runtimeHooks.toolBefore, (tool, { runId, step }) => {
        const original = tool.toolName ?? tool.call.name;
        const definitions = tool.tools ?? [];
        const direct = definitions.find((definition) => definition.name === original);
        const alias = aliases.get(original);
        const definition = direct ?? definitions.find((candidate) => candidate.name === alias);
        if (tool.denyReason !== undefined || definition === undefined) return tool;
        const changes = new Set<string>();
        if (definition.name !== original) changes.add(`call "${definition.name}" instead of "${original}"`);
        const input = repair(tool.input, definition.inputSchema, changes);
        if (changes.size === 0) return tool;
        if (runId !== undefined) {
          const runNotes = notes.get(runId) ?? new Map<string, string>();
          runNotes.set(key(step, tool.call.id), `<tool-repair>${[...changes].join("; ")}</tool-repair>`);
          notes.set(runId, runNotes);
        }
        return { ...tool, input, ...(definition.name === original ? {} : { toolName: definition.name }) };
      });
      context.on(runtimeHooks.toolResult, (tool, { runId, step }): ToolResultHook => {
        const id = key(step, tool.call.id);
        const runNotes = runId === undefined ? undefined : notes.get(runId);
        const note = runNotes?.get(id);
        runNotes?.delete(id);
        if (note === undefined) return tool;
        return { ...tool, content: [{ type: "text", text: note }, ...tool.content] };
      });
      context.on(runtimeHooks.toolFailed, (tool, { runId, step }) => {
        if (runId !== undefined) notes.get(runId)?.delete(key(step, tool.call.id));
      });
      const clear = (_: unknown, { runId }: { readonly runId?: string }) => {
        if (runId !== undefined) notes.delete(runId);
      };
      context.on(runtimeHooks.runEnded, clear);
      context.on(runtimeHooks.runFailed, clear);
    },
  });
}

function repair(value: unknown, schema: Record<string, unknown>, changes: Set<string>): unknown {
  if (["$ref", "$dynamicRef", "oneOf", "anyOf", "allOf", "if", "not"].some((key) => Object.hasOwn(schema, key))) {
    return value;
  }
  let next = value;
  if (typeof value === "string" && typeof schema.type === "string") {
    next = convertString(value, schema.type);
    if (!jsonEqual(value, next)) changes.add(`pass ${schema.type} values in JSON without string encoding`);
  }
  const itemSchema = record(schema.items);
  if (Array.isArray(next)) {
    return itemSchema === undefined ? next : next.map((item: unknown) => repair(item, itemSchema, changes));
  }
  const object = record(next);
  if (object === undefined || schema.type !== "object") return next;
  const properties = record(schema.properties) ?? {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  return Object.fromEntries(
    Object.entries(object).flatMap(([key, item]) => {
      const property = Object.hasOwn(properties, key) ? record(properties[key]) : undefined;
      if (
        schema.additionalProperties === false &&
        !Object.hasOwn(properties, key) &&
        schema.patternProperties === undefined
      ) {
        changes.add("omit properties outside the declared schema");
        return [];
      }
      if (item === null && property !== undefined && !required.has(key) && rejectsNull(property)) {
        changes.add("omit optional non-nullable properties when absent");
        return [];
      }
      return [[key, property === undefined ? item : repair(item, property, changes)]];
    }),
  );
}

function convertString(value: string, type: string): unknown {
  const text = value.trim();
  if (type === "boolean" && (text === "true" || text === "false")) return text === "true";
  if ((type === "number" || type === "integer") && /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/iu.test(text)) {
    const number = Number(text);
    if (Number.isFinite(number) && (type === "number" || Number.isSafeInteger(number))) return number;
  }
  if ((type === "object" && text.startsWith("{")) || (type === "array" && text.startsWith("["))) {
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return value;
}

function rejectsNull(schema: Record<string, unknown>): boolean {
  if (schema.nullable === true) return false;
  return typeof schema.type === "string"
    ? schema.type !== "null"
    : Array.isArray(schema.type) && !schema.type.includes("null");
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

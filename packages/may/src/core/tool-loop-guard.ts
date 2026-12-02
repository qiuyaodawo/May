import { canonicalize } from "json-canonicalize";
import { definePlugin, type PluginDefinition } from "../plugin/index.js";
import { runtimeHooks } from "./hooks.js";
import type { ModelRequest } from "./model.js";
import { userMessage } from "./types.js";

/** @experimental */
export interface ToolLoopGuardOptions {
  readonly warnAfter?: number;
  readonly haltAfter?: number;
  readonly recentCalls?: number;
  readonly ignorePagination?: boolean;
}

const pagination = /^(?:page|pageSize|offset|cursor|nextCursor|limit|skip)$/iu;
interface CallShape {
  readonly key: string;
  readonly numbers: readonly number[];
}

/** @experimental */
export function createToolLoopGuardPlugin(options: ToolLoopGuardOptions = {}): PluginDefinition {
  const warnAfter = options.warnAfter ?? 3;
  const haltAfter = options.haltAfter ?? 5;
  const recentCalls = options.recentCalls ?? Math.max(haltAfter, 8);
  const ignorePagination = options.ignorePagination === true;
  if (
    ![warnAfter, haltAfter, recentCalls].every(Number.isSafeInteger) ||
    warnAfter < 1 ||
    haltAfter <= warnAfter ||
    recentCalls < haltAfter
  ) {
    throw new RangeError("Tool loop thresholds require 1 <= warnAfter < haltAfter <= recentCalls");
  }
  return definePlugin({
    id: "may.tool-loop-guard",
    version: "1.0.0",
    scope: "application",
    requiresHooks: [runtimeHooks.toolBefore, runtimeHooks.modelBefore, runtimeHooks.runEnded, runtimeHooks.runFailed],
    setup(context) {
      const runs = new Map<string, { calls: CallShape[]; warnings: Set<string> }>();
      context.on(
        runtimeHooks.toolBefore,
        (tool, { runId }) => {
          if (runId === undefined || tool.denyReason !== undefined) return tool;
          const name = tool.toolName ?? tool.call.name;
          const known = tool.tools?.some((definition) => definition.name === name) ?? true;
          const numbers: number[] = [];
          const key = canonicalize([
            name.trim().toLowerCase(),
            known ? normalize(tool.input, numbers, ignorePagination) : null,
          ]);
          const state = runs.get(runId) ?? { calls: [], warnings: new Set<string>() };
          runs.set(runId, state);
          state.calls.push({ key, numbers });
          if (state.calls.length > recentCalls) state.calls.shift();
          const repeats = state.calls.filter(
            (call) =>
              call.key === key &&
              call.numbers.every((old, index) => {
                const value = numbers[index];
                return (
                  value !== undefined &&
                  Math.abs(old - value) <= Math.max(1, Math.min(Math.abs(old), Math.abs(value)) * 0.02)
                );
              }),
          ).length;
          const warning = `Repeated calls to "${name}" are not making progress. Inspect previous results and choose a different action.`;
          if (repeats === warnAfter) state.warnings.add(warning);
          return repeats >= haltAfter ? { ...tool, denyReason: warning } : tool;
        },
        { order: 100 },
      );
      context.on(
        runtimeHooks.modelBefore,
        (request, { runId }): ModelRequest => {
          const state = runId === undefined ? undefined : runs.get(runId);
          if (state === undefined || state.warnings.size === 0) return request;
          const text = [...state.warnings].join("\n");
          state.warnings.clear();
          return { ...request, messages: [...request.messages, userMessage(text)] };
        },
        { order: 100 },
      );
      const clear = (_: unknown, { runId }: { readonly runId?: string }) => {
        if (runId !== undefined) runs.delete(runId);
      };
      context.on(runtimeHooks.runEnded, clear);
      context.on(runtimeHooks.runFailed, clear);
    },
  });
}

function normalize(value: unknown, numbers: number[], ignorePagination: boolean): unknown {
  if (typeof value === "number" && Number.isFinite(value)) {
    numbers.push(value);
    return ["number"];
  }
  if (typeof value === "string") return ["string", value.trim().replace(/\s+/gu, " ")];
  if (Array.isArray(value)) return ["array", value.map((item: unknown) => normalize(item, numbers, ignorePagination))];
  if (typeof value !== "object" || value === null) return [typeof value, value];
  return [
    "object",
    Object.keys(value)
      .sort()
      .filter((key) => !ignorePagination || !pagination.test(key))
      .map((key) => [key, normalize((value as Record<string, unknown>)[key], numbers, ignorePagination)]),
  ];
}

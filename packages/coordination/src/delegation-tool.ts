import { createHash } from "node:crypto";
import type { Tool } from "@sortedyuan/may/core";
import { childWaitOptions, waitPolicies } from "./runtime-child-waits.js";
import { messagingTools } from "./messaging-tools.js";
import type { DelegationWaitOptions, TaskExecutionContext, TaskSpec } from "./types.js";
import { validateTaskFiles } from "./validation.js";

/** @experimental */
export interface DelegationToolOptions extends DelegationWaitOptions {
  /** 宿主当前授权的角色；模型在描述中可以直接看到它们。 */
  readonly agents?: readonly string[];
  /** 描述本次部署的文件与工具语义的宿主规则。 */
  readonly guidance?: string;
  /** 单个子任务说明的最大字节数，与宿主输入限制一致。 */
  readonly maxInputBytes?: number;
  readonly background?: boolean;
}

const MAX_CHILDREN = 8;

type DelegateInput = { tasks: TaskSpec[]; background?: boolean; waitPolicy?: DelegationWaitOptions["waitPolicy"] };

function waitSettings(options: DelegationToolOptions, value: unknown): DelegationWaitOptions {
  if (value !== undefined && options.waitPolicy === undefined)
    throw new TypeError("Selecting a wait policy is not enabled");
  const waitPolicy = value === undefined ? options.waitPolicy : waitPolicies.find((policy) => policy === value);
  if (value !== undefined && waitPolicy === undefined) throw new TypeError("Invalid delegation waitPolicy");
  if (waitPolicy === "all") return { waitPolicy };
  return childWaitOptions({
    ...(waitPolicy === undefined ? {} : { waitPolicy }),
    ...(waitPolicy === "batch" && options.batchWindowMs !== undefined ? { batchWindowMs: options.batchWindowMs } : {}),
  });
}

function waitSchema(options: DelegationToolOptions) {
  return options.waitPolicy === undefined
    ? {}
    : {
        waitPolicy: {
          type: "string",
          enum: [...waitPolicies],
          description: `Wake on all outcomes, any outcome, first complete success or a short batch. Default: ${options.waitPolicy}.`,
        },
      };
}

/** 能力对象携带身份；发送方和命令 id 都不接受模型输入。
 * @experimental
 */
export function delegationTool(
  context: TaskExecutionContext,
  yielded: () => void,
  options: DelegationToolOptions = {},
): Tool {
  const agents = options.agents ?? [];
  return {
    name: "delegate_tasks",
    workspaceEffect: "read",
    permissionVersion: "coordination-delegation-v1",
    description: [
      "Delegate independent child tasks to allowed agents, then continue after their outcomes arrive.",
      "Use graph-unique task ids, one agent per task, and give every child a complete standalone brief: the goal, necessary context, the exact files it owns, constraints, expected evidence, and report format. Declare file ownership in the files list.",
      options.waitPolicy === undefined
        ? "By default, the parent yields its slot after this complete tool step, children run, and the parent wakes with all child outcomes, including failures and cancellations. Submit dependent tasks after their prerequisites arrive."
        : `The parent yields after this step and wakes according to waitPolicy (default ${options.waitPolicy}). Only accepted tasks run. Collect outstanding results with wait_for_delegated_tasks. Finish only when no further foreground results are needed.`,
      "Do not approve for children, do not resubmit the same work, and never ask a child for a decision only the user can make. Do not promise an intermediate answer while children run.",
      ...(agents.length === 0 ? [] : [`Currently authorized roles: ${agents.join(", ")}.`]),
      ...(options.guidance === undefined ? [] : [options.guidance]),
      ...(options.background === true
        ? [
            "Set background to true to continue immediately with the returned task IDs. Use check_delegated_task to inspect progress and, where available, cancel_delegated_task or steer_delegated_task for a direct child.",
          ]
        : options.waitPolicy === undefined
          ? ["Do not poll or cancel children."]
          : []),
    ].join(" "),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["tasks"],
      properties: {
        ...(options.background === true ? { background: { type: "boolean" } } : {}),
        ...waitSchema(options),
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: MAX_CHILDREN,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "agent", "input"],
            properties: {
              id: { type: "string", description: "Graph-unique task id" },
              agent: { type: "string", description: "One authorized role" },
              input: { type: "string", description: "Complete standalone brief for this child" },
              files: {
                type: "array",
                maxItems: 128,
                items: { type: "string" },
                description:
                  "Workspace-relative files this child may modify; an empty list allows no file modifications",
              },
            },
          },
        },
      },
    },
    parse(value: unknown): DelegateInput {
      if (
        typeof value !== "object" ||
        value === null ||
        Array.isArray(value) ||
        Object.keys(value).some(
          (key) => key !== "tasks" && key !== "waitPolicy" && !(options.background === true && key === "background"),
        )
      )
        throw new TypeError("Expected only a tasks array");
      const { tasks, background, waitPolicy } = value as {
        tasks?: unknown;
        background?: unknown;
        waitPolicy?: unknown;
      };
      const wait = waitSettings(options, waitPolicy);
      if (background && waitPolicy !== undefined) throw new TypeError("Background delegation cannot wait");
      if (background !== undefined && typeof background !== "boolean")
        throw new TypeError("background must be a boolean");
      if (!Array.isArray(tasks) || tasks.length === 0 || tasks.length > MAX_CHILDREN)
        throw new TypeError(`Between 1 and ${MAX_CHILDREN} child tasks are required`);
      return {
        ...(background ? {} : wait),
        ...(background === undefined ? {} : { background }),
        tasks: tasks.map((task) => {
          if (
            !task ||
            typeof task !== "object" ||
            Array.isArray(task) ||
            Object.keys(task).some((key) => !["id", "agent", "input", "files"].includes(key)) ||
            [task.id, task.agent, task.input].some((value) => typeof value !== "string")
          )
            throw new TypeError("Each child needs only id, agent and input strings, plus optional files");
          if (Buffer.byteLength(task.input, "utf8") > (options.maxInputBytes ?? 65_536))
            throw new RangeError(`Each child brief is limited to ${options.maxInputBytes ?? 65_536} bytes`);
          if (task.files !== undefined) validateTaskFiles(task.files as string[]);
          return {
            id: task.id,
            agent: task.agent,
            input: task.input,
            ...(task.files === undefined ? {} : { files: [...(task.files as string[])] }),
          };
        }),
      };
    },
    async execute(input, call) {
      call.signal.throwIfAborted();
      if (!context.delegate) throw new Error("Delegation is not available in this host");
      const commandId = `delegate-${createHash("sha256").update(call.idempotencyKey).digest("hex")}`;
      const request = input as DelegateInput;
      const background = request.background === true;
      if (background && options.background !== true) throw new Error("Background delegation is not enabled");
      if (background && request.waitPolicy !== undefined) throw new TypeError("Background delegation cannot wait");
      const wait = waitSettings(options, request.waitPolicy);
      const receipt =
        background || wait.waitPolicy
          ? await context.delegate(commandId, request.tasks, background ? { background } : wait)
          : await context.delegate(commandId, request.tasks);
      if (!background && receipt.taskIds.length > 0) yielded();
      return receipt;
    },
  };
}

/** Scoped controls for collecting additional outcomes or starting the next stage.
 * @experimental
 */
export function createDelegationControlTools(
  context: TaskExecutionContext,
  yielded: () => void,
  options: DelegationToolOptions = {},
): Tool[] {
  const command = (name: string, key: string) => name + "-" + createHash("sha256").update(key).digest("hex");
  return [
    ...messagingTools(context, yielded)
      .filter((tool) => tool.name === "send_message")
      .map((tool) => ({
        ...tool,
        description:
          "Send guidance to an authorized task by ID for its next turn. This does not interrupt a running task or revive a finished task.",
      })),
    {
      name: "wait_for_delegated_tasks",
      workspaceEffect: "read",
      description:
        "Yield until selected direct children have results. Supply the outstanding task IDs. Do not poll or redelegate the same work.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["taskIds"],
        properties: {
          taskIds: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string" } },
          ...waitSchema(options),
        },
      },
      async execute(input, call) {
        call.signal.throwIfAborted();
        if (!context.waitForDelegatedTasks) throw new Error("Child waits unavailable");
        if (
          !input ||
          typeof input !== "object" ||
          !("taskIds" in input) ||
          Object.keys(input).some((key) => !["taskIds", "waitPolicy"].includes(key)) ||
          !Array.isArray(input.taskIds) ||
          !input.taskIds.length ||
          input.taskIds.some((id) => typeof id !== "string")
        )
          throw new TypeError("Expected a nonempty array of child taskIds");
        const wait = waitSettings(options, "waitPolicy" in input ? input.waitPolicy : undefined);
        await context.waitForDelegatedTasks(command("wait-children", call.idempotencyKey), input.taskIds, wait);
        yielded();
        return { taskIds: input.taskIds };
      },
    },
    {
      name: "continue_delegated_task",
      workspaceEffect: "read",
      description:
        "Give a direct child with partial=true its next instruction in the same Session and wait for its result. Do not repeat prior side effects.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["taskId", "input"],
        properties: { taskId: { type: "string" }, input: { type: "string" } },
      },
      async execute(value, call) {
        call.signal.throwIfAborted();
        if (!context.continueDelegatedTask) throw new Error("Child continuation unavailable");
        if (
          !value ||
          typeof value !== "object" ||
          !("taskId" in value) ||
          !("input" in value) ||
          Object.keys(value).some((key) => !["taskId", "input"].includes(key)) ||
          typeof value.taskId !== "string" ||
          typeof value.input !== "string" ||
          !value.input.trim()
        )
          throw new TypeError("Expected taskId and continuation input");
        await context.continueDelegatedTask(command("continue-child", call.idempotencyKey), value.taskId, value.input);
        yielded();
        return { taskId: value.taskId };
      },
    },
  ];
}

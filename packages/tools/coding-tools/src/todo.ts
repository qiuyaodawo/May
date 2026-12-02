import type { Tool } from "@sortedyuan/may/core";
import { z } from "zod";

const todo = z
  .object({
    id: z.string().trim().min(1),
    content: z.string().trim().min(1),
    status: z.enum(["pending", "in_progress", "completed", "cancelled"]),
    priority: z.enum(["low", "normal", "high"]),
  })
  .strict();
const update = todo.partial().required({ id: true });
const input = z
  .object({
    action: z.enum(["list", "replace", "update"]),
    items: z.array(update).max(128).optional(),
  })
  .strict();

/** @experimental */
export interface ToolTodo {
  readonly id: string;
  readonly content: string;
  readonly status: "pending" | "in_progress" | "completed" | "cancelled";
  readonly priority: "low" | "normal" | "high";
}

/** @experimental */
export interface TodoToolInput {
  readonly action: "list" | "replace" | "update";
  readonly items?:
    | readonly {
        readonly id: string;
        readonly content?: string | undefined;
        readonly status?: ToolTodo["status"] | undefined;
        readonly priority?: ToolTodo["priority"] | undefined;
      }[]
    | undefined;
}

/** @experimental */
export interface ToolTodoStore {
  read(): Promise<readonly ToolTodo[]>;
  /** Serialize the update with other operations on the same store. */
  write(update: (current: readonly ToolTodo[]) => readonly ToolTodo[]): Promise<readonly ToolTodo[]>;
}

/** @experimental */
export function createTodoTool(
  options: { readonly store?: ToolTodoStore } = {},
): Tool<TodoToolInput, readonly ToolTodo[]> {
  let saved: readonly ToolTodo[] = [];
  const store = options.store ?? {
    async read() {
      return saved.map((item) => ({ ...item }));
    },
    async write(update: (current: readonly ToolTodo[]) => readonly ToolTodo[]) {
      saved = update(saved);
      return saved.map((item) => ({ ...item }));
    },
  };
  return {
    name: "todo",
    description: "List, replace, or update the session task list.",
    inputSchema: z.toJSONSchema(input),
    parse(value) {
      const parsed = input.parse(value);
      if ((parsed.action === "list") !== (parsed.items === undefined)) {
        throw new TypeError("Provide items for replace and update");
      }
      if (parsed.items && new Set(parsed.items.map(({ id }) => id)).size !== parsed.items.length) {
        throw new TypeError("Task ids must be unique");
      }
      return parsed;
    },
    async execute({ action, items = [] }, context) {
      context.signal.throwIfAborted();
      if (action === "list") return store.read();
      return store.write((current) => {
        context.signal.throwIfAborted();
        if (action === "replace") return z.array(todo).parse(items);
        const byId = new Map(current.map((item) => [item.id, item]));
        for (const item of items) {
          const previous = byId.get(item.id);
          if (previous === undefined) throw new TypeError(`Unknown task ${item.id}`);
          byId.set(item.id, todo.parse({ ...previous, ...item }));
        }
        return [...byId.values()];
      });
    },
  };
}

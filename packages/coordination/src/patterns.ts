import type { TaskSpec } from "./types.js";

/** A chain is a graph, not a separate execution engine.
 * @experimental
 */
export function pipeline(tasks: readonly Omit<TaskSpec, "dependsOn">[]): TaskSpec[] {
  let previous: string | undefined;
  return tasks.map((task) => {
    const dependsOn = previous === undefined ? [] : [previous];
    previous = task.id;
    return { ...task, dependsOn };
  });
}

/** All workers must succeed. Their explicit answers become the reducer's input.
 * @experimental
 */
export function parallelTasks(
  workers: readonly Omit<TaskSpec, "dependsOn">[],
  reducer: Omit<TaskSpec, "dependsOn">,
): TaskSpec[] {
  return [
    ...workers.map((task) => ({ ...task, dependsOn: [] })),
    { ...reducer, dependsOn: workers.map((task) => task.id) },
  ];
}

import type { CallToolResult, RequestOptions, Tool } from "@modelcontextprotocol/client";
import type { McpHostClient } from "./host-client.js";
import type { McpInteractionOwner } from "./interactions.js";
import type { McpTaskJournal } from "./task-journal.js";
import { McpTaskRuntime, type McpTaskUpdateOptions, type McpTaskWaitOptions } from "./task-runtime.js";
import { taskFailure } from "./tasks.js";
import type { McpOperationOptions, McpServerOptions } from "./types.js";
import { fingerprint } from "./value-support.js";

export class ConnectionTasks {
  private readonly taskRuntime: McpTaskRuntime | undefined;
  private readonly taskOperations = new Set<Promise<unknown>>();

  constructor(
    private readonly options: McpServerOptions,
    private readonly client: McpHostClient,
    journal: McpTaskJournal | undefined,
    currentTool: (name: string) => Promise<Tool>,
    authorizationIdentity: () => string | undefined,
    private readonly runCapability: <T>(
      method: string,
      options: McpOperationOptions,
      work: (request: RequestOptions) => Promise<T>,
      timeout?: number,
    ) => Promise<T>,
  ) {
    if (options.tasks && journal !== undefined)
      this.taskRuntime = new McpTaskRuntime(options.id, client, journal, async (name) => {
        const definition = await currentTool(name);
        const destination =
          options.transport === "streamable-http"
            ? [
                "streamable-http",
                new URL(options.url).href,
                Object.entries(options.headers ?? {})
                  .map(([name, value]) => [name.toLowerCase(), value])
                  .sort(),
                authorizationIdentity(),
              ]
            : ["stdio", options.command, options.args, options.cwd, options.env];
        return {
          definition,
          binding: {
            serverId: options.id,
            protocolVersion: "2026-07-28",
            endpointIdentity: fingerprint(destination),
            toolName: name,
            toolDefinitionHash: fingerprint(definition),
          },
        };
      });
  }

  callTool(
    definition: Tool,
    input: Record<string, unknown>,
    owner: McpInteractionOwner | undefined,
    request: RequestOptions,
  ): Promise<CallToolResult> {
    const runtime = this.taskRuntime;
    if (runtime === undefined) return this.client.callTool({ name: definition.name, arguments: input }, request);
    return this.trackTask(() => runtime.start(definition, input, this.taskOwner(owner), request));
  }

  taskOperation(
    action: "get" | "update" | "wait",
    id: string,
    options: McpOperationOptions & McpTaskWaitOptions & McpTaskUpdateOptions,
  ) {
    if (options.retryAbandonedInputs !== undefined && typeof options.retryAbandonedInputs !== "boolean")
      throw taskFailure(this.options.id, "invalid task input retry option");
    if (
      action === "wait" &&
      options.timeoutMs !== undefined &&
      (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 86_400_000)
    )
      throw taskFailure(this.options.id, "invalid local task wait budget");
    const runtime = this.requireTaskRuntime();
    const owner = this.taskOwner(options.owner);
    return this.trackTask(() =>
      this.runCapability(
        `tasks/${action}`,
        options,
        (request) =>
          action === "wait"
            ? runtime.wait(id, owner, request, options)
            : action === "update"
              ? runtime.update(id, owner, request, options)
              : runtime.get(id, owner, request),
        action === "wait" ? (options.timeoutMs ?? 300_000) : undefined,
      ),
    );
  }

  cancelTask(id: string, options: McpOperationOptions) {
    const runtime = this.requireTaskRuntime();
    const owner = this.taskOwner(options.owner);
    return this.trackTask(() =>
      this.runCapability("tasks/cancel", options, (request) => runtime.cancel(id, owner, request)),
    );
  }

  private trackTask<T>(work: () => Promise<T>): Promise<T> {
    const operation = work();
    this.taskOperations.add(operation);
    return operation.finally(() => {
      this.taskOperations.delete(operation);
    });
  }

  private taskOwner(owner: McpInteractionOwner | undefined): McpInteractionOwner {
    if (!owner?.workspaceId || !owner.sessionId)
      throw taskFailure(this.options.id, "Tasks require a trusted workspace/Session owner");
    return owner;
  }

  private requireTaskRuntime(): McpTaskRuntime {
    if (this.taskRuntime === undefined) throw taskFailure(this.options.id, "Tasks are not enabled on this endpoint");
    return this.taskRuntime;
  }

  async drain(): Promise<void> {
    await Promise.allSettled(this.taskOperations);
  }
}

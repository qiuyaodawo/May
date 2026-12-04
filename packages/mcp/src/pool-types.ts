import type { Tool, TraceAttributes, Tracer } from "@sortedyuan/may/core";
import type { McpAppSession, McpAppsHostOptions, McpAppOpenOptions } from "./apps.js";
import type { McpHostServices } from "./host-services.js";
import type { McpInteractionBroker, McpInteractionOwner } from "./interactions.js";
import type { McpOAuthManager } from "./oauth.js";
import type { McpTaskJournal, McpTaskRecord } from "./task-journal.js";
import type { McpTaskSnapshot, McpTaskWaitOptions, McpTaskUpdateOptions } from "./task-runtime.js";
import type {
  McpClientEvent,
  McpCompletion,
  McpCompletionParams,
  McpOperationOptions,
  McpPromptExpansion,
  McpReadOptions,
  McpResourceRead,
  McpResourceSubscription,
  McpServerCatalog,
  McpServerOptions,
  McpServerStatus,
} from "./types.js";

/** @experimental */
export interface OpenMcpClientPoolOptions {
  readonly apps?: McpAppsHostOptions;
  readonly interactions?: McpInteractionBroker;
  readonly hostServices?: McpHostServices;
  readonly taskJournal?: McpTaskJournal;
  readonly servers: readonly McpServerOptions[];
  readonly tracer?: Tracer;
  readonly traceAttributes?: TraceAttributes;
  readonly signal?: AbortSignal;
  readonly oauth?: McpOAuthManager;
  readonly clientInfo?: {
    readonly name: string;
    readonly version: string;
  };
}

/** @experimental */
export interface McpClientPool {
  readonly interactions?: McpInteractionBroker | undefined;
  readonly tools: readonly Tool[];
  readonly events: AsyncIterable<McpClientEvent>;
  status(): readonly McpServerStatus[];
  catalog(): readonly McpServerCatalog[];
  refresh(serverId?: string, signal?: AbortSignal): Promise<void>;
  reconnect(serverId: string, signal?: AbortSignal): Promise<void>;
  readResource(serverId: string, uri: string, options?: McpReadOptions): Promise<McpResourceRead>;
  readResourceTemplate(
    serverId: string,
    template: string,
    variables: Readonly<Record<string, string | string[]>>,
    options?: McpReadOptions,
  ): Promise<McpResourceRead>;
  getPrompt(
    serverId: string,
    name: string,
    args?: Readonly<Record<string, string>>,
    options?: McpOperationOptions,
  ): Promise<McpPromptExpansion>;
  complete(serverId: string, params: McpCompletionParams, options?: McpOperationOptions): Promise<McpCompletion>;
  subscribeResource(serverId: string, uri: string, options?: McpOperationOptions): Promise<McpResourceSubscription>;
  openApp(serverId: string, toolName: string, options: McpAppOpenOptions): Promise<McpAppSession>;
  listTasks(owner: McpInteractionOwner): Promise<readonly McpTaskRecord[]>;
  getTask(serverId: string, id: string, options?: McpOperationOptions): Promise<McpTaskSnapshot>;
  updateTask(
    serverId: string,
    id: string,
    options?: McpOperationOptions & McpTaskUpdateOptions,
  ): Promise<McpTaskSnapshot>;
  cancelTask(serverId: string, id: string, options?: McpOperationOptions): Promise<McpTaskRecord>;
  waitTask(serverId: string, id: string, options?: McpOperationOptions & McpTaskWaitOptions): Promise<McpTaskSnapshot>;
  forgetTask(serverId: string, id: string, owner: McpInteractionOwner): Promise<void>;
  close(): Promise<void>;
}

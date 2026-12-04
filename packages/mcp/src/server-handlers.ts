import { createHash, randomUUID } from "node:crypto";
import { Server, specTypeSchemas } from "@modelcontextprotocol/server";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { freezeToolInput, omitUndefined, type Tool, type ToolExecutionContext } from "@sortedyuan/may/core";
import {
  assertMcpContentSize,
  mcpToolResultContent,
  mcpResourceToUserMessage,
  mcpPromptToUserMessage,
} from "./content.js";
import { bounded, denied, label, validatePrincipal } from "./server-auth.js";
import type { MayMcpPrincipal, MayMcpServerOptions } from "./server-types.js";
import { freezeTree } from "./value-support.js";

export function createServerFactory(options: MayMcpServerOptions, lifetime: AbortSignal, timeout: number) {
  const validator = new AjvJsonSchemaValidator();
  const tools = (options.tools ?? []).map(({ tool, result }) => {
    if (typeof tool.execute !== "function" || typeof result !== "function" || tool.inputSchema.type !== "object")
      throw new Error("Exported tools require execution and public-result projection");
    const frozen = Object.freeze({
      ...tool,
      execute: tool.execute.bind(tool),
      ...omitUndefined({ parse: tool.parse?.bind(tool) }),
      inputSchema: freezeTree(structuredClone(tool.inputSchema)),
    });
    return { tool: frozen, result, validate: validator.getValidator(frozen.inputSchema) };
  });
  const resources = (options.resources ?? []).map((entry) => ({
    ...entry,
    definition: freezeTree(structuredClone(entry.definition)),
  }));
  const prompts = (options.prompts ?? []).map((entry) => ({
    ...entry,
    definition: freezeTree(structuredClone(entry.definition)),
  }));
  if (
    resources.some((entry) => typeof entry.read !== "function" || !label(entry.definition.name)) ||
    prompts.some((entry) => typeof entry.get !== "function")
  )
    throw new Error("Invalid resource or prompt export");
  for (const keys of [
    tools.map(({ tool }) => tool.name),
    resources.map(({ definition }) => definition.uri),
    prompts.map(({ definition }) => definition.name),
  ]) {
    if (keys.length > 256 || new Set(keys).size !== keys.length || keys.some((key) => !label(key)))
      throw new Error("Invalid or duplicate May MCP export");
  }
  assertMcpContentSize([
    tools.map(({ tool }) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
    resources.map((e) => e.definition),
    prompts.map((e) => e.definition),
  ]);
  const workspaceId = options.workspaceId;

  const valid = (principal: MayMcpPrincipal) => validatePrincipal(principal, workspaceId);
  return (principal: MayMcpPrincipal, reauthenticate?: (signal: AbortSignal) => Promise<void>) => {
    valid(principal);
    const trusted = freezeTree(structuredClone(principal));
    const check = async (signal: AbortSignal, method: string, target?: string) => {
      signal.throwIfAborted();
      valid(trusted);
      if (reauthenticate !== undefined) await bounded(signal, () => reauthenticate(signal));
      if (
        (await bounded(signal, () =>
          options.authorize(omitUndefined({ principal: trusted, workspaceId, signal, method, target })),
        )) !== true
      )
        throw denied();
      signal.throwIfAborted();
      valid(trusted);
    };
    const server = new GuardedServer(check, lifetime, timeout);
    const permitted = async <T>(
      entries: readonly T[],
      key: (entry: T) => string,
      method: string,
      signal: AbortSignal,
    ) => {
      const result: T[] = [];
      for (const entry of entries) {
        try {
          await check(signal, method, key(entry));
          result.push(entry);
        } catch {
          signal.throwIfAborted();
        }
      }
      return result;
    };
    if (tools.length) {
      server.registerCapabilities({ tools: {} });
      server.setRequestHandler("tools/list", async (_request, ctx) => ({
        tools: (await permitted(tools, (e) => e.tool.name, "tools/call", ctx.mcpReq.signal)).map(({ tool }) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema as { type: "object" },
        })),
      }));
      server.setRequestHandler("tools/call", async (request, ctx) => {
        const signal = ctx.mcpReq.signal;
        const entry = tools.find(({ tool }) => tool.name === request.params.name);
        if (entry === undefined) throw denied();
        await check(signal, "tools/call", entry.tool.name);
        const raw = structuredClone(request.params.arguments ?? {});
        if (!entry.validate(raw).valid) throw new Error("Invalid exported tool input");
        const parsedInput = entry.tool.parse ? await entry.tool.parse(raw) : raw;
        signal.throwIfAborted();
        const input = freezeToolInput(parsedInput);
        const operationId = randomUUID();
        const scope = {
          workspaceId,
          principalId: trusted.id,
          sessionId: `mcp-export:${digest(JSON.stringify([workspaceId, trusted.id]))}`,
        };
        const context: ToolExecutionContext = {
          signal,
          scope,
          runId: operationId,
          toolCallId: operationId,
          idempotencyKey: operationId,
          step: 0,
          report() {},
        };
        // Recheck after permission waits, immediately before the actual side effect.
        const guardedTool: Tool = {
          ...entry.tool,
          permissionVersion: digest(
            JSON.stringify([
              entry.tool.permissionVersion,
              workspaceId,
              trusted,
              entry.tool.name,
              entry.tool.inputSchema,
            ]),
          ),
          execute: async (value, current) => {
            const effectiveSignal = current.signal === signal ? signal : AbortSignal.any([signal, current.signal]);
            await check(effectiveSignal, "tools/call", entry.tool.name);
            return entry.tool.execute(value, {
              ...context,
              ...current,
              signal: effectiveSignal,
              scope,
              runId: operationId,
              toolCallId: operationId,
              idempotencyKey: operationId,
            });
          },
        };
        try {
          const output = await bounded(signal, () => options.executor.execute({ tool: guardedTool, input, context }));
          await check(signal, "tools/call", entry.tool.name);
          const result = await bounded(signal, () => Promise.resolve(entry.result(output)));
          mcpToolResultContent("may-export", entry.tool.name, result);
          const parsed = specTypeSchemas.CallToolResult["~standard"].validate(result);
          if (parsed.issues !== undefined) throw denied();
          await check(signal, "tools/call", entry.tool.name);
          return parsed.value;
        } catch {
          signal.throwIfAborted();
          return {
            isError: true,
            content: [{ type: "text", text: "Exported tool denied or failed; no automatic replay" }],
          };
        }
      });
    }
    if (resources.length) {
      server.registerCapabilities({ resources: {} });
      server.setRequestHandler("resources/list", async (_request, ctx) => ({
        resources: (await permitted(resources, (e) => e.definition.uri, "resources/read", ctx.mcpReq.signal)).map(
          (e) => e.definition,
        ),
      }));
      server.setRequestHandler("resources/templates/list", async () => ({ resourceTemplates: [] }));
      server.setRequestHandler("resources/read", async (request, ctx) => {
        const entry = resources.find((e) => e.definition.uri === request.params.uri);
        if (entry === undefined) throw denied();
        await check(ctx.mcpReq.signal, "resources/read", entry.definition.uri);
        const result = await bounded(ctx.mcpReq.signal, () =>
          entry.read({ principal: trusted, workspaceId, signal: ctx.mcpReq.signal }),
        );
        mcpResourceToUserMessage({ serverId: "may-export", uri: entry.definition.uri, result, fromCache: false });
        const parsed = specTypeSchemas.ReadResourceResult["~standard"].validate(result);
        if (
          parsed.issues !== undefined ||
          result.contents.some((item) => item.uri !== entry.definition.uri) ||
          result.contents.length > 128
        )
          throw denied();
        await check(ctx.mcpReq.signal, "resources/read", entry.definition.uri);
        return { ...parsed.value, ttlMs: 0, cacheScope: "private" as const };
      });
    }
    if (prompts.length) {
      server.registerCapabilities({ prompts: {} });
      server.setRequestHandler("prompts/list", async (_request, ctx) => ({
        prompts: (await permitted(prompts, (e) => e.definition.name, "prompts/get", ctx.mcpReq.signal)).map(
          (e) => e.definition,
        ),
      }));
      server.setRequestHandler("prompts/get", async (request, ctx) => {
        const entry = prompts.find((e) => e.definition.name === request.params.name);
        if (entry === undefined) throw denied();
        const args = request.params.arguments ?? {};
        if (
          Object.keys(args).some((key) => !entry.definition.arguments?.some((arg) => arg.name === key)) ||
          entry.definition.arguments?.some((arg) => arg.required && args[arg.name] === undefined)
        )
          throw denied();
        await check(ctx.mcpReq.signal, "prompts/get", entry.definition.name);
        const result = await bounded(ctx.mcpReq.signal, () =>
          entry.get(freezeTree(structuredClone(args)), { principal: trusted, workspaceId, signal: ctx.mcpReq.signal }),
        );
        mcpPromptToUserMessage({ serverId: "may-export", name: entry.definition.name, arguments: args, result });
        const parsed = specTypeSchemas.GetPromptResult["~standard"].validate(result);
        if (parsed.issues !== undefined || result.messages.length > 128) throw denied();
        await check(ctx.mcpReq.signal, "prompts/get", entry.definition.name);
        return parsed.value;
      });
    }
    return server;
  };
}

class GuardedServer extends Server {
  private active = 0;
  constructor(
    private readonly check: (signal: AbortSignal, method: string) => Promise<void>,
    private readonly lifetime: AbortSignal,
    private readonly timeout: number,
  ) {
    super({ name: "may-export", version: "0.1.0" });
  }
  protected override _wrapHandler(...args: Parameters<Server["_wrapHandler"]>): ReturnType<Server["_wrapHandler"]> {
    const wrapped = super._wrapHandler(...args);
    return async (request, context) => {
      if (this.active >= 64) throw denied();
      this.active++;
      const signal = AbortSignal.any([context.mcpReq.signal, this.lifetime, AbortSignal.timeout(this.timeout)]);
      try {
        await this.check(signal, args[0]);
        return await bounded(signal, () => wrapped(request, { ...context, mcpReq: { ...context.mcpReq, signal } }));
      } catch {
        throw denied();
      } finally {
        // Never publish callback/permission/provider exceptions.
        this.active--;
      }
    };
  }
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

import { createInterface } from "node:readline";
import { isAbsolute, join } from "node:path";
import { FileSessionCatalog } from "@sortedyuan/may/session/catalog";
import { omitUndefined, serializeError } from "@sortedyuan/may/core";
import { getDefaultMaybeCodeDataDirectory, resolveWorkspace } from "../configured-resolvers.js";
import type { OpenConfiguredMaybeCodeOptions } from "../configured-options.js";
import type { MaybeCodeController } from "../controller.js";
import type { MaybeCodeAcpCommand } from "../noninteractive-args.js";
import { isAgentMode } from "../agent-mode.js";
import { flushStdout, redirectConsoleToStderr } from "../stdio.js";
import { agentVersion, promptParam, RpcError, RpcPeer, stringParam, type RpcRequest } from "./protocol.js";
import { AcpSession } from "./session.js";
import { replayUpdates, sendUpdate } from "./updates.js";

type OpenController = (options: OpenConfiguredMaybeCodeOptions) => Promise<MaybeCodeController>;

export async function runAcpServer(command: MaybeCodeAcpCommand, open: () => Promise<OpenController>): Promise<number> {
  const restore = redirectConsoleToStderr();
  const reader = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  const peer = new RpcPeer();
  const server = new AcpServer(command, peer, open);
  const tasks = new Set<Promise<void>>();
  let signalExit: number | undefined;
  const stop = (code: number) => {
    signalExit = code;
    reader.close();
    process.stdin.destroy();
  };
  const interrupt = () => stop(130);
  const terminate = () => stop(143);
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  try {
    let inputDone: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      inputDone = resolve;
    });
    reader.on("line", (line: string) => {
      if (!line.trim()) return;
      const request = peer.receive(line);
      if (!request) return;
      const task = server
        .dispatch(request)
        .then(
          (result) => peer.result(request.id, result),
          (error: unknown) => peer.error(request.id, error),
        )
        .finally(() => {
          tasks.delete(task);
        });
      tasks.add(task);
    });
    reader.once("close", inputDone);
    await done;
    await server.close(tasks);
    return signalExit ?? 0;
  } catch (error) {
    process.stderr.write(`ACP: ${serializeError(error).message}\n`);
    return signalExit ?? 1;
  } finally {
    reader.close();
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", terminate);
    restore();
    await flushStdout();
  }
}

class AcpServer {
  private initialization: Promise<string> | undefined;
  private closing = false;
  private readonly sessions = new Map<string, AcpSession>();
  private readonly opening = new Map<string, Promise<AcpSession>>();
  private readonly catalog = new FileSessionCatalog(join(getDefaultMaybeCodeDataDirectory(), "catalog.json"));

  constructor(
    private readonly command: MaybeCodeAcpCommand,
    private readonly peer: RpcPeer,
    private readonly open: () => Promise<OpenController>,
  ) {}

  async dispatch({ method, params }: RpcRequest): Promise<unknown> {
    if (method === "initialize") {
      if (
        typeof params.protocolVersion !== "number" ||
        !Number.isInteger(params.protocolVersion) ||
        params.protocolVersion < 1
      ) {
        throw new RpcError(-32602, "protocolVersion must be a positive integer");
      }
      this.initialization ??= agentVersion();
      const version = await this.initialization;
      return {
        protocolVersion: 1,
        agentInfo: { name: "maybecode", title: "MaybeCode", version },
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, setMode: {} } },
        _meta: { steering: { supported: true } },
      };
    }
    if (!this.initialization) throw new RpcError(-32000, "Call initialize first");
    await this.initialization;
    switch (method) {
      case "session/new":
      case "session/load": {
        const mcp = params.mcpServers;
        if (mcp !== undefined && (!Array.isArray(mcp) || mcp.length)) {
          throw new RpcError(-32602, "Use the MaybeCode configuration to register MCP servers");
        }
        const id = method === "session/load" ? stringParam(params, "sessionId") : undefined;
        const workspace = await this.workspace(params.cwd);
        const session = await this.openSession(workspace, id);
        if (id !== undefined) {
          if (session.hasActiveTurn) throw new RpcError(-32602, "Cannot reload a session while a prompt is active");
          replayUpdates(this.peer, id, await session.app.history());
        }
        return { ...(id === undefined ? { sessionId: session.app.sessionId } : {}), modes: session.modes };
      }
      case "session/list": {
        const workspace = await this.workspace(params.cwd);
        return {
          sessions: (await this.catalog.list(workspace)).map((session) => ({
            sessionId: session.id,
            cwd: session.workspace,
            title: session.title,
            updatedAt: new Date(session.lastUsedAt).toISOString(),
          })),
        };
      }
      case "session/prompt":
        return this.session(params).prompt(promptParam(params));
      case "session/cancel":
        this.session(params).cancel();
        return {};
      case "session/set_mode": {
        const session = this.session(params);
        const mode = params.modeId;
        if (!isAgentMode(mode)) throw new RpcError(-32602, "modeId must be build or plan");
        if (session.app.application.agentMode !== mode) {
          await session.app.transition((app) => app.setAgentMode(mode));
          sendUpdate(this.peer, session.app.sessionId, { sessionUpdate: "current_mode_update", currentModeId: mode });
        }
        return {};
      }
      case "_session/steering":
        return this.session(params).steer(promptParam(params));
      default:
        throw new RpcError(-32601, `Method not found: ${method}`);
    }
  }

  private session(params: Record<string, unknown>): AcpSession {
    const session = this.sessions.get(stringParam(params, "sessionId"));
    if (!session) throw new RpcError(-32602, "Unknown session; use session/new or session/load");
    return session;
  }

  private async workspace(cwd: unknown): Promise<string> {
    if (cwd !== undefined && (typeof cwd !== "string" || !isAbsolute(cwd))) {
      throw new RpcError(-32602, "cwd must be an absolute workspace path");
    }
    const workspace = await resolveWorkspace(cwd ?? this.command.workspace ?? process.cwd());
    if (this.command.workspace !== undefined && workspace !== (await resolveWorkspace(this.command.workspace))) {
      throw new RpcError(-32602, "cwd differs from the configured --workspace");
    }
    return workspace;
  }

  private async openSession(workspace: string, id?: string): Promise<AcpSession> {
    if (this.closing) throw new RpcError(-32000, "ACP is closing");
    if (id === undefined) return this.createSession(workspace);
    const existing = this.sessions.get(id);
    const session = existing ?? (await this.openExisting(workspace, id));
    if (session.app.workspace !== workspace) throw new RpcError(-32602, "Session belongs to a different workspace");
    return session;
  }

  private async openExisting(workspace: string, id: string): Promise<AcpSession> {
    let opening = this.opening.get(id);
    if (!opening) {
      opening = this.createSession(workspace, id);
      this.opening.set(id, opening);
    }
    try {
      return await opening;
    } finally {
      this.opening.delete(id);
    }
  }

  private async createSession(workspace: string, sessionId?: string): Promise<AcpSession> {
    const open = await this.open();
    const app = await open(
      omitUndefined({
        workspace,
        sessionId,
        configPath: this.command.configPath,
        model: this.command.model,
        permissionMode: this.command.permissionMode,
      }),
    );
    if (this.closing) {
      await app.close();
      throw new RpcError(-32000, "ACP is closing");
    }
    const session = new AcpSession(app, this.peer);
    this.sessions.set(app.sessionId, session);
    return session;
  }

  async close(tasks: Set<Promise<void>>): Promise<void> {
    this.closing = true;
    this.peer.close();
    for (const session of this.sessions.values()) session.cancel();
    await Promise.allSettled(tasks);
    const results = await Promise.allSettled([...this.sessions.values()].map((session) => session.close()));
    const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
    if (errors.length) throw new AggregateError(errors, "ACP session shutdown failed");
  }
}

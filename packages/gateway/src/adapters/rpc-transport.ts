import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { createConnection, type Socket } from "node:net";
import {
  createMessageConnection,
  ErrorCodes,
  ResponseError,
  StreamMessageReader,
  StreamMessageWriter,
  type MessageConnection,
} from "vscode-jsonrpc/node";
import { terminateProcessTree } from "@sortedyuan/may/storage";

/** @experimental */
export type GatewayRpcOptions =
  | {
      transport: "stdio";
      command: string;
      args?: string[];
      cwd?: string;
      env?: Record<string, string>;
      timeoutMs?: number;
      executionTimeoutMs?: number;
    }
  | {
      transport: "socket";
      path?: string;
      host?: string;
      port?: number;
      timeoutMs?: number;
      executionTimeoutMs?: number;
    };

/** @experimental */
export class RpcOutcomeUnknownError extends Error {
  readonly outcome = "unknown";
  constructor(
    readonly method: string,
    readonly requestId?: string,
  ) {
    super(`RPC ${method} 的结果未能确认，请按原请求 ID 查询状态。`);
  }
}

export interface RpcTransport {
  connection: MessageConnection;
  process?: ChildProcessWithoutNullStreams;
  socket?: Socket;
}

export async function connect(options: GatewayRpcOptions): Promise<RpcTransport> {
  const timeout = options.timeoutMs ?? 30_000;
  if (options.transport === "stdio") {
    const child = spawn(options.command, options.args ?? [], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: "pipe",
      windowsHide: true,
      detached: process.platform !== "win32",
      shell: false,
    });
    child.stderr.resume();
    await once(child, "spawn");
    return {
      connection: createMessageConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin)),
      process: child,
    };
  }
  const socket = connectSocket(options);
  const timer = setTimeout(() => socket.destroy(new Error("RPC socket connection timed out")), timeout);
  try {
    await once(socket, "connect");
  } finally {
    clearTimeout(timer);
  }
  return {
    connection: createMessageConnection(new StreamMessageReader(socket), new StreamMessageWriter(socket)),
    socket,
  };
}

function connectSocket(options: Extract<GatewayRpcOptions, { transport: "socket" }>): Socket {
  if (options.path !== undefined) return createConnection(options.path);
  if (options.port === undefined) throw new Error("Invalid RPC socket port");
  return createConnection({ host: options.host ?? "127.0.0.1", port: options.port }).setNoDelay(true);
}

export async function closeTransport(transport: RpcTransport, timeoutMs: number): Promise<void> {
  transport.connection.dispose();
  transport.socket?.destroy();
  const child = transport.process;
  if (child === undefined) return;
  try {
    await terminateRpcChild(child, timeoutMs);
  } finally {
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
  }
}

async function terminateRpcChild(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<void> {
  if (process.platform === "win32") {
    if (!(await terminateProcessTree(child))) throw new Error("RPC process tree termination could not be confirmed");
    return;
  }
  const waitExit = (limitMs: number): Promise<boolean> => {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const onExit = () => {
        clearTimeout(timer);
        child.removeListener("error", onExit);
        resolve(true);
      };
      const timer = setTimeout(() => {
        child.removeListener("exit", onExit);
        child.removeListener("error", onExit);
        resolve(false);
      }, limitMs);
      child.once("exit", onExit);
      child.once("error", onExit);
    });
  };
  const graceMs = Math.min(timeoutMs, 5_000);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill();
    await waitExit(graceMs);
  }
  if (!(await terminateProcessTree(child, graceMs)))
    throw new Error("RPC process tree termination could not be confirmed");
}

export async function sendRpcRequest(
  connection: MessageConnection,
  method: string,
  params: object,
  requestId: string | undefined,
  timeoutMs: number,
): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const operation = connection.sendRequest(method, params);
    if (!timeoutMs) return await operation;
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new RpcOutcomeUnknownError(method, requestId)), timeoutMs);
      }),
    ]);
  } catch (error) {
    if (error instanceof RpcOutcomeUnknownError) throw error;
    const transportCodes: readonly number[] = [
      ErrorCodes.MessageReadError,
      ErrorCodes.MessageWriteError,
      ErrorCodes.PendingResponseRejected,
      ErrorCodes.ConnectionInactive,
    ];
    if (error instanceof ResponseError && !transportCodes.includes(error.code)) throw error;
    throw new RpcOutcomeUnknownError(method, requestId);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

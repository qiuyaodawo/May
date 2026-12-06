import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import { defineAgent } from "@sortedyuan/may";
import { executeRecordedRequest } from "@sortedyuan/may/core";
import { FileSessionStore } from "@sortedyuan/may/session/file-store";
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from "vscode-jsonrpc/node";
import { createGatewayRpcAdapter, createMayAgentAdapter, RpcOutcomeUnknownError } from "../../dist/adapters/index.js";

test("May adapter isolates report() throws so subsequent runs keep relaying and release evicts cleanly", async (t) => {
  const directory = await createTestDirectory(t, "gateway/may-relay-release");
  const store = new FileSessionStore(directory);
  const turn2Reported = Promise.withResolvers();
  const adapter = createMayAgentAdapter({
    agentId: "relay-test",
    store,
    definition: (tools) =>
      defineAgent({
        toolSource: tools,
        model: {
          supportsRequestRecording: true,
          async *stream(request, options) {
            const label = request.messages.at(-1)?.content[0]?.text ?? "unknown";
            yield* executeRecordedRequest(
              { version: 1, adapter: "test", purpose: "generation", request, body: { label } },
              options.recordRequest,
              options.signal,
              async function* () {
                if (options.signal.aborted) throw options.signal.reason;
                yield { type: "text.delta", delta: `reply-${label}` };
                if (label === "first") {
                  if (!options.signal.aborted) await once(options.signal, "abort");
                  throw options.signal.reason;
                }
                if (label === "second") {
                  await turn2Reported.promise;
                }
                yield {
                  type: "response.completed",
                  message: { role: "assistant", content: [{ type: "text", text: `reply-${label}` }] },
                };
              },
            );
          },
        },
      }),
  });
  t.after(() => adapter.close());

  const conversationId = await adapter.createConversation("relay-conv");
  let threwOnce = false;
  await assert.rejects(
    adapter.execute({
      conversationId,
      inputId: "input-1",
      input: { role: "user", content: [{ type: "text", text: "first" }] },
      signal: new AbortController().signal,
      tools: [],
      shouldYield: () => false,
      report() {
        if (!threwOnce) {
          threwOnce = true;
          throw new Error("Transient report failure");
        }
      },
    }),
  );

  const received = [];
  const second = await adapter.execute({
    conversationId,
    inputId: "input-2",
    input: { role: "user", content: [{ type: "text", text: "second" }] },
    signal: new AbortController().signal,
    tools: [],
    shouldYield: () => false,
    report(event) {
      received.push(event);
      turn2Reported.resolve();
    },
  });
  assert.equal(second.text, "reply-second");
  assert.ok(received.length > 0, "relay must remain alive for subsequent runs after a report() error");

  await Promise.all([adapter.release(conversationId), adapter.release(conversationId)]);
  const afterRelease = await adapter.execute({
    conversationId,
    inputId: "input-3",
    input: { role: "user", content: [{ type: "text", text: "third" }] },
    signal: new AbortController().signal,
    tools: [],
    shouldYield: () => false,
    report() {},
  });
  assert.equal(afterRelease.text, "reply-third");
});

test("RPC adapter clears failed cancel promises so retries succeed and closes cleanly if reconnect fails", async (t) => {
  let cancelAttempts = 0;
  let connections = 0;
  const reconnectStarted = Promise.withResolvers();
  const releaseReconnect = Promise.withResolvers();
  const sockets = new Set();
  const peers = new Set();
  const server = createServer((socket) => {
    socket.setNoDelay(true);
    connections += 1;
    const connectionIndex = connections;
    sockets.add(socket);
    const peer = createMessageConnection(new StreamMessageReader(socket), new StreamMessageWriter(socket));
    peers.add(peer);
    peer.onRequest("gateway/initialize", async () => {
      if (connectionIndex > 1) {
        reconnectStarted.resolve();
        await releaseReconnect.promise;
        throw new Error("Reconnect refused");
      }
      return {
        protocolVersion: 1,
        capabilities: {
          cancel: true,
          steer: false,
          resume: false,
          delete: false,
          approvals: false,
          collaboration: false,
          media: [],
        },
      };
    });
    peer.onRequest("conversation/cancel", () => {
      cancelAttempts += 1;
      if (cancelAttempts === 1) {
        return new Promise(() => {
          // Intentionally hang first cancel attempt to force RpcOutcomeUnknownError timeout.
        });
      }
      return { cancelled: true };
    });
    peer.listen();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  let adapter;
  t.after(async () => {
    releaseReconnect.resolve();
    await adapter?.close().catch(() => undefined);
    for (const peer of peers) peer.dispose();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });

  const port = server.address().port;
  adapter = await createGatewayRpcAdapter("rpc-cancel", {
    transport: "socket",
    host: "127.0.0.1",
    port,
    timeoutMs: 250,
  });

  await assert.rejects(adapter.cancel("conv-1"), RpcOutcomeUnknownError);
  await adapter.cancel("conv-1");
  assert.equal(cancelAttempts, 2, "failed cancel must not stay cached and block retry");

  await adapter.cancel("conv-1");
  assert.equal(cancelAttempts, 3, "cancel outside execute() must not cache indefinitely");

  for (const socket of sockets) socket.destroy();
  await assert.rejects(adapter.cancel("conv-1"), RpcOutcomeUnknownError);
  const reconnectingInspect = adapter.inspect("conv-1", "input-1");
  await reconnectStarted.promise;
  const closing = adapter.close();
  releaseReconnect.resolve();
  await assert.rejects(reconnectingInspect);
  await closing;
});

test("RPC adapter close escalates to SIGKILL when stdio child ignores SIGTERM", { timeout: 15_000 }, async (t) => {
  const jsonrpcUrl = import.meta.resolve("vscode-jsonrpc/node");
  const childScript = `
    process.on("SIGTERM", () => {});
    const { createMessageConnection, StreamMessageReader, StreamMessageWriter } = await import(${JSON.stringify(jsonrpcUrl)});
    const conn = createMessageConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
    conn.onRequest("gateway/initialize", () => ({
      protocolVersion: 1,
      capabilities: {
        cancel: false,
        steer: false,
        resume: false,
        delete: false,
        approvals: false,
        collaboration: false,
        media: [],
      },
    }));
    conn.listen();
  `;
  const adapter = await createGatewayRpcAdapter("rpc-sigterm-ignore", {
    transport: "stdio",
    command: process.execPath,
    args: ["--input-type=module", "-e", childScript],
    timeoutMs: 1_500,
  });
  t.after(() => adapter.close());

  const started = performance.now();
  await adapter.close();
  assert.ok(performance.now() - started < 5_000, "close() must terminate unresponsive stdio child within bounded time");
});

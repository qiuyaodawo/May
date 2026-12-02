import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { defineTool } from "@sortedyuan/may/core";
import { z } from "zod";
import { McpCapabilities } from "../dist/capabilities.js";
import { McpContentError, openMcpClientPool } from "../dist/index.js";
import { createMayMcpBearerAuthenticator, createMayMcpServer } from "../dist/server.js";
import { boundMcpResponse } from "../dist/transports.js";

test("boundMcpResponse handles uppercase Content-Type, CR-only, CRLF, and chunk-split SSE frames", async () => {
  const payload = "x".repeat(4 * 1024 * 1024);
  const chunks = [
    Buffer.from(`data: ${payload}\r`, "utf8"),
    Buffer.from(`\n\r`, "utf8"),
    Buffer.from(`\ndata: ${payload}\r\rdata: ${payload}\n\n`, "utf8"),
  ];
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  const bounded = boundMcpResponse(
    new Response(stream, {
      status: 200,
      headers: { "Content-Type": "TEXT/EVENT-STREAM; charset=utf-8" },
    }),
  );
  const text = await bounded.text();
  assert.ok(text.length > 12 * 1024 * 1024, "three 4 MiB SSE frames must each reset their 10 MiB frame limit");

  const oversized = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from(`data: ${"a".repeat(10 * 1024 * 1024 + 16)}\n\n`, "utf8"));
      controller.close();
    },
  });
  const bad = boundMcpResponse(
    new Response(oversized, {
      status: 200,
      headers: { "Content-Type": "TEXT/EVENT-STREAM" },
    }),
  );
  await assert.rejects(bad.text(), McpContentError);
});

test("McpCapabilities.subscribe rolls back remote subscription and watch count when runner fails post-work", async () => {
  let remoteClosed = 0;
  let resolveRemoteClosed;
  const fakeClient = {
    setNotificationHandler() {},
    getProtocolEra: () => "modern",
    async listen() {
      return {
        honoredFilter: { resourceSubscriptions: ["file:///a.txt"] },
        closed: new Promise((resolve) => {
          resolveRemoteClosed = resolve;
        }),
        async close() {
          remoteClosed += 1;
          resolveRemoteClosed?.();
        },
      };
    },
  };
  const capabilities = new McpCapabilities(
    fakeClient,
    { id: "srv", transport: "stdio", command: "noop" },
    async (_method, _options, work) => {
      await work({}, fakeClient);
      throw new Error("post-work authorization revoked");
    },
  );
  capabilities.updateCatalog({
    capabilities: { resources: { subscribe: true } },
    tools: [],
    resources: [],
    resourceTemplates: [],
    prompts: [],
  });

  await assert.rejects(capabilities.subscribe("file:///a.txt"), /post-work authorization revoked/u);
  assert.equal(remoteClosed, 1, "remote subscription must be closed on post-work rejection");
  await capabilities.close();
});

test(
  "createMayMcpServer preserves executor signal, report, and traceContext while enforcing authoritative scope",
  { timeout: 10_000 },
  async (t) => {
    const token = "t".repeat(40);
    const auth = createMayMcpBearerAuthenticator([{ token, principal: { id: "alice", workspaceId: "ws-1" } }]);
    const reports = [];
    let observed;
    const executorController = new AbortController();
    const customExecutor = {
      async execute({ tool, input, context }) {
        return await tool.execute(input, {
          ...context,
          signal: executorController.signal,
          report: (update) => reports.push(update),
          traceContext: { traceId: "trace-123", spanId: "span-456" },
          scope: { workspaceId: "spoofed", principalId: "spoofed", sessionId: "spoofed" },
          runId: "spoofed-run",
        });
      },
    };
    let exported;
    const http = createServer(async (req, res) => {
      const abort = new AbortController();
      res.on("close", () => abort.abort());
      try {
        const request = new Request(`http://127.0.0.1:${http.address().port}${req.url}`, {
          method: req.method,
          headers: req.headers,
          ...(req.method === "POST" ? { body: req, duplex: "half" } : {}),
          signal: abort.signal,
        });
        const response = await exported.fetch(request);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      } catch {
        res.writeHead(500).end();
      }
    });
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    t.after(() => {
      http.close();
      http.closeAllConnections();
    });
    const endpoint = `http://127.0.0.1:${http.address().port}/mcp`;
    exported = createMayMcpServer({
      endpoint,
      workspaceId: "ws-1",
      authenticate: auth.authenticate,
      executor: customExecutor,
      authorize: () => true,
      tools: [
        {
          tool: defineTool({
            name: "echo",
            description: "Inspect context",
            schema: z.object({ abortSelf: z.boolean().optional() }),
            async execute(input, context) {
              context.report({ type: "status", message: "running" });
              if (input.abortSelf) executorController.abort(new Error("executor timeout"));
              observed = {
                aborted: context.signal.aborted,
                scope: context.scope,
                runId: context.runId,
                traceContext: context.traceContext,
              };
              return { ok: true };
            },
          }),
          result: () => ({ content: [{ type: "text", text: "ok" }] }),
        },
      ],
    });
    t.after(() => exported.close());
    const pool = await openMcpClientPool({
      servers: [
        {
          id: "exported",
          transport: "streamable-http",
          url: endpoint,
          headers: { authorization: `Bearer ${token}` },
        },
      ],
    });
    t.after(() => pool.close());
    const tool = pool.tools.find((entry) => entry.name.endsWith("echo"));
    assert.ok(tool);
    await tool.execute(
      { abortSelf: true },
      {
        runId: "client-run",
        step: 1,
        toolCallId: "client-call",
        idempotencyKey: "client-call",
        signal: new AbortController().signal,
        report() {},
      },
    );
    assert.ok(observed);
    assert.equal(observed.aborted, true, "executor signal abort must propagate into tool context.signal");
    assert.deepEqual(reports, [{ type: "status", message: "running" }]);
    assert.deepEqual(observed.traceContext, { traceId: "trace-123", spanId: "span-456" });
    assert.equal(observed.scope.workspaceId, "ws-1");
    assert.equal(observed.scope.principalId, "alice");
    assert.notEqual(observed.runId, "spoofed-run");
  },
);

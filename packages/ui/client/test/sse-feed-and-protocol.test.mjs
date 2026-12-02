import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { AgentWorkspace, defineAgent } from "@sortedyuan/may";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { InMemorySessionCatalog } from "@sortedyuan/may/session/catalog";
import { until } from "@sortedyuan/test-support";
import { ApplicationUiHost } from "../dist/application.js";
import { SseEventFeed, startUiServer } from "../dist/server.js";
import { UiClient } from "../dist/index.js";

const TOKEN = "sse-feed-protocol-token-0123456789ab";
const TINY_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8X8AAAAASUVORK5CYII=";

class FakeSink extends EventEmitter {
  destroyed = false;
  chunks = [];
  backpressured = false;

  write(chunk) {
    if (this.destroyed) return false;
    this.chunks.push(chunk);
    return !this.backpressured;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("close");
  }
}

test("SseEventFeed encodes once when subscribers exist, skips encoding when idle, and evicts stalled clients", () => {
  let encodes = 0;
  let revision = 0;
  const feed = new SseEventFeed({
    maxSubscribers: 8,
    maxQueueFrames: 3,
    coalesceMs: 0,
    interactiveHeartbeatMs: 60_000,
    statusHeartbeatMs: 60_000,
    encodeInvalidation: () => {
      encodes += 1;
      return JSON.stringify({ revision });
    },
  });

  // Zero subscribers -> zero serialization
  revision = 1;
  feed.notify();
  feed.broadcastInvalidation();
  assert.equal(encodes, 0);

  const healthyA = new FakeSink();
  const healthyB = new FakeSink();
  const stalled = new FakeSink();
  let stalledReason = null;

  assert.equal(feed.subscribe(healthyA, { mode: "interactive" }), true);
  assert.equal(feed.subscribe(healthyB, { mode: "status" }), true);
  assert.equal(
    feed.subscribe(stalled, {
      mode: "interactive",
      onDisconnect: (reason) => {
        stalledReason = reason;
      },
    }),
    true,
  );
  assert.equal(feed.size, 3);

  // Encode once across all 3 subscribers
  revision = 2;
  feed.notify();
  assert.equal(encodes, 1);
  assert.equal(healthyA.chunks.at(-1), 'event: invalidate\ndata: {"revision":2}\n\n');
  assert.equal(healthyB.chunks.at(-1), 'event: invalidate\ndata: {"revision":2}\n\n');
  assert.equal(stalled.chunks.at(-1), 'event: invalidate\ndata: {"revision":2}\n\n');

  // Stall one client and overflow its 3-frame queue
  stalled.backpressured = true;
  revision = 3;
  feed.notify(); // write returns false -> enters draining state
  revision = 4;
  feed.notify(); // queued 1
  revision = 5;
  feed.notify(); // queued 2
  revision = 6;
  feed.notify(); // queued 3 (at capacity)
  assert.equal(stalled.destroyed, false);
  revision = 7;
  feed.notify(); // overflows -> evicted

  assert.equal(stalled.destroyed, true);
  assert.equal(stalledReason, "backpressure");
  assert.equal(feed.size, 2);
  assert.equal(healthyA.chunks.at(-1), 'event: invalidate\ndata: {"revision":7}\n\n');
  assert.equal(healthyB.chunks.at(-1), 'event: invalidate\ndata: {"revision":7}\n\n');

  feed.close();
  assert.equal(feed.size, 0);
  assert.equal(healthyA.destroyed, true);
  assert.equal(healthyB.destroyed, true);
});

test(
  "protocol supports estimatedCostUsd, multimodal image attachments, and approval denial feedback",
  { timeout: 30_000 },
  async (t) => {
    const store = new InMemorySessionStore();
    const seenMessages = [];
    const seenFeedback = [];
    let turn = 0;

    const definition = defineAgent({
      model: {
        async *stream(request) {
          seenMessages.push(request.messages);
          turn += 1;
          if (turn === 1) {
            yield {
              type: "response.completed",
              message: {
                role: "assistant",
                content: [],
                toolCalls: [{ id: "tc-1", name: "danger_tool", input: { action: "rm" } }],
              },
            };
            return;
          }
          yield {
            type: "response.completed",
            message: { role: "assistant", content: [{ type: "text", text: "understood" }] },
          };
        },
      },
      tools: [
        {
          name: "danger_tool",
          description: "Tool requiring approval",
          inputSchema: { type: "object", properties: { action: { type: "string" } } },
          execute: () => "executed",
        },
      ],
      permissionPolicy: () => "ask",
      sessionHistory: false,
      requestRecording: "off",
    });

    const app = await AgentWorkspace.open({
      workspace: "protocol-ext-fixture",
      store,
      catalog: new InMemorySessionCatalog(),
      openApplication: (selection) => definition.open({ ...selection, store }),
    });

    const host = new ApplicationUiHost(app, {
      product: { id: "fixture", title: "Fixture", subtitle: "", resourceKind: "session", suggestions: [] },
      contextUsage: async () => ({ usedTokens: 1200, maxTokens: 10_000, percent: 12, estimatedCostUsd: 0.0125 }),
      onApprovalFeedback: (requestId, decision, feedback) => {
        seenFeedback.push({ requestId, decision, feedback });
      },
    });

    const server = await startUiServer({ host, token: TOKEN, port: 0, assets: new Map(), close: () => host.close() });
    t.after(() => server.close());

    const client = new UiClient(server.url);
    t.after(() => client.disconnect());
    await client.connect(TOKEN);

    assert.equal(client.state.snapshot?.contextUsage?.estimatedCostUsd, 0.0125);

    // Submit message with image attachment
    await client.command("message.submit", { text: "inspect screenshot" }, client.state.snapshot?.selectedId ?? null, {
      attachments: [{ data: TINY_PNG_BASE64, mimeType: "image/png", filename: "shot.png" }],
    });

    await until(t, () => (client.state.snapshot?.interactions.length ?? 0) === 1);
    const firstUser = seenMessages[0]?.find((m) => m.role === "user");
    assert.ok(firstUser);
    assert.equal(
      firstUser.content.some((part) => part.type === "image" && part.source.type === "base64"),
      true,
    );

    const interaction = client.state.snapshot?.interactions[0];
    assert.ok(interaction);
    await client.command(
      "approval.resolve",
      { id: interaction.id, decision: "deny" },
      client.state.snapshot?.selectedId ?? null,
      { feedback: "Use a read-only check instead." },
    );

    await until(t, () => seenFeedback.length === 1);
    assert.deepEqual(seenFeedback[0], {
      requestId: interaction.id,
      decision: "deny",
      feedback: "Use a read-only check instead.",
    });

    // Reject invalid MIME type attachment
    const badRes = await fetch(`${server.url}/api/ui/commands`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({
        version: 1,
        hostId: host.hostId,
        requestId: "bad-attachment-1",
        name: "message.submit",
        targetId: client.state.snapshot?.selectedId ?? null,
        expectedActiveId: client.state.snapshot?.activeId,
        args: { text: "bad" },
        attachments: [{ data: "AAAA", mimeType: "image/svg+xml" }],
      }),
    });
    assert.equal(badRes.status, 400);
  },
);

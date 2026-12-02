import assert from "node:assert/strict";
import test from "node:test";
import { inspectImage } from "@sortedyuan/media";
import { validateChannelInput } from "@sortedyuan/gateway/delivery";
import {
  feishuInput,
  feishuMemberInputs,
  feishuRecallInput,
  feishuDeliveryRequest,
  feishuImageRequest,
  FeishuAdapter,
} from "../../dist/channels/feishu/index.js";

test("Feishu message, recall and membership conversion retain original identities", () => {
  const input = feishuInput(
    {
      event_id: "ev_document",
      sender: { sender_type: "user", sender_id: { open_id: "ou_reader" } },
      message: {
        message_id: "om_document",
        chat_id: "oc_readers",
        chat_type: "group",
        message_type: "text",
        content: JSON.stringify({ text: "@_user_1 Read documentation" }),
        mentions: [{ key: "@_user_1", id: { open_id: "ou_bot" } }],
        thread_id: "omt_thread",
        parent_id: "om_parent",
      },
    },
    "feishu:cli_document",
    "ou_bot",
  );
  assert.equal(input.text, "Read documentation");
  assert.equal(input.mentioned, true);
  assert.equal(
    feishuRecallInput({ event_id: "ev_recall", message_id: input.messageId, chat_id: input.conversation }, input)
      .eventType,
    "delete",
  );
  const members = feishuMemberInputs(
    {
      event_id: "ev_member",
      chat_id: "oc_readers",
      users: [{ user_id: { open_id: "ou_reader" } }, { user_id: { open_id: "ou_reader" } }],
    },
    input.account,
    true,
  );
  assert.equal(members.length, 1);
  assert.equal(members[0].eventType, "member-joined");
  const delivery = feishuDeliveryRequest({
    id: "document",
    conversation: input.conversation,
    text: input.text,
    threadId: input.threadId,
    replyTo: input.replyTo,
  });
  assert.equal(delivery.path, "/im/v1/messages/om_parent/reply");
  assert.equal(delivery.body.reply_in_thread, true);
  assert.throws(
    () =>
      feishuDeliveryRequest({
        id: "document",
        conversation: input.conversation,
        text: input.text,
        threadId: input.threadId,
      }),
    /requires a reply/,
  );
});

test("Feishu PNG upload uses actual image decoding and validates credential format", async () => {
  const image = await inspectImage(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPfkAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  const form = await feishuImageRequest(image);
  assert.equal(form.get("image_type"), "message");
  const uploaded = await inspectImage(new Uint8Array(await form.get("image").arrayBuffer()));
  assert.equal(uploaded.mediaType, "image/png");
  assert.equal(uploaded.width, image.width);
  assert.throws(() => new FeishuAdapter({ enabled: true, appId: "invalid-format", allowUsers: [] }, ""), /credentials/);
});

test("APPS-5 & APPS-6: Feishu bounds attachments, keeps valid member revocations, and retries startup", async () => {
  const fileInput = feishuInput(
    {
      event_id: "ev_file",
      sender: { sender_type: "user", sender_id: { open_id: "ou_reader" } },
      message: {
        message_id: "om_file",
        chat_id: "oc_chat",
        chat_type: "p2p",
        message_type: "file",
        content: JSON.stringify({ file_key: "k".repeat(400), file_name: "n".repeat(2000), file_size: -1 }),
      },
    },
    "feishu:cli_0123456789abcdef",
  );
  assert.ok(fileInput);
  assert.equal(fileInput.attachments[0].id.length, 256);
  assert.equal(fileInput.attachments[0].name.length, 1024);
  assert.equal(fileInput.attachments[0].size, undefined);
  validateChannelInput(fileInput);

  // Batch revocation skips entries missing open_id instead of aborting remaining users.
  const revocations = feishuMemberInputs(
    {
      event_id: "ev_del",
      chat_id: "oc_group",
      users: [{ user_id: {} }, { user_id: { open_id: "ou_alice" } }, { user_id: { open_id: "ou_bob" } }],
    },
    "feishu:cli_0123456789abcdef",
    false,
  );
  assert.deepEqual(
    revocations.map((item) => [item.sender, item.eventType]),
    [
      ["ou_alice", "member-left"],
      ["ou_bob", "member-left"],
    ],
  );

  // Startup retries transient 503 failures and reaches listening state.
  let authAttempts = 0;
  let wsStarted = 0;
  const controller = new AbortController();
  const adapter = new FeishuAdapter(
    { enabled: true, appId: "cli_0123456789abcdef", allowUsers: ["ou_alice"] },
    "secret-value",
    async (url) => {
      const target = String(url);
      if (target.includes("/tenant_access_token/")) {
        authAttempts += 1;
        if (authAttempts === 1) return new Response("unavailable", { status: 503 });
        return new Response(JSON.stringify({ code: 0, tenant_access_token: "tok" }));
      }
      return new Response(JSON.stringify({ code: 0, bot: { open_id: "ou_bot" } }));
    },
    {
      retryBaseMs: 5,
      createWsClient: () => ({
        async start() {
          wsStarted += 1;
          controller.abort();
        },
        close() {},
        getConnectionStatus: () => ({ state: "connected" }),
      }),
    },
  );
  await adapter.run(async () => {}, { get: () => undefined, put: async () => {}, values: () => [] }, controller.signal);
  assert.equal(authAttempts, 2);
  assert.equal(wsStarted, 1);

  // Permanent 401 stops retrying and sets credential-error.
  const failing = new FeishuAdapter(
    { enabled: true, appId: "cli_0123456789abcdef", allowUsers: ["ou_alice"] },
    "secret-value",
    async () => new Response("unauthorized", { status: 401 }),
    { retryBaseMs: 5 },
  );
  await failing.run(
    async () => {},
    { get: () => undefined, put: async () => {}, values: () => [] },
    new AbortController().signal,
  );
  assert.equal(failing.status(), "credential-error");
});

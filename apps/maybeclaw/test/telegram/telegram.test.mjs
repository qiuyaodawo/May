import assert from "node:assert/strict";
import test from "node:test";
import { inspectImage } from "@sortedyuan/media";
import { validateChannelInput } from "@sortedyuan/gateway/delivery";
import {
  telegramInput,
  telegramMemberInput,
  telegramDeliveryRouting,
  telegramImageRequest,
  TelegramAdapter,
} from "../../dist/channels/telegram/index.js";

test("Telegram message conversion retains platform routing and strips addressed mentions", () => {
  const input = telegramInput(
    {
      update_id: 33,
      message: {
        message_id: 89,
        message_thread_id: 14,
        from: { id: 991, is_bot: false },
        chat: { id: -412, type: "supergroup" },
        text: "@may Read documentation",
        entities: [{ type: "mention", offset: 0, length: 4 }],
        reply_to_message: { message_id: 88, from: { id: 271 } },
      },
    },
    "telegram:271",
    "may",
  );
  assert.equal(input.text, "Read documentation");
  assert.equal(input.mentioned, true);
  assert.equal(input.replyToBot, true);
  assert.deepEqual(telegramDeliveryRouting({ threadId: input.threadId, replyTo: input.replyTo }), {
    message_thread_id: 14,
    reply_parameters: { message_id: 88 },
  });
  assert.throws(() => telegramDeliveryRouting({ replyTo: "1.3" }), /Invalid/);
  const member = telegramMemberInput(
    {
      update_id: 34,
      chat_member: {
        chat: { id: -412, type: "supergroup" },
        old_chat_member: { status: "member" },
        new_chat_member: { status: "left", user: { id: 991, is_bot: false } },
      },
    },
    "telegram:271",
  );
  assert.equal(member.eventType, "member-left");
});

test("Telegram prepares an actual PNG upload and validates credential format", async () => {
  const image = await inspectImage(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPfkAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  const request = telegramImageRequest("991", image);
  assert.equal(request.method, "sendPhoto");
  assert.deepEqual(Buffer.from(await request.body.get("photo").arrayBuffer()), Buffer.from(image.data));
  assert.throws(() => new TelegramAdapter({ enabled: true, allowUsers: ["991"] }, "invalid-format"), /token format/);
});

test("APPS-5: Telegram clamps attachment metadata and advances cursor past malformed poison updates", async () => {
  const input = telegramInput(
    {
      update_id: 50,
      message: {
        message_id: 12,
        from: { id: 991, is_bot: false },
        chat: { id: 991, type: "private" },
        document: {
          file_id: "file-valid-id",
          file_unique_id: "u".repeat(500),
          file_name: "a".repeat(2048),
          mime_type: "x".repeat(400),
          file_size: -5,
        },
      },
    },
    "telegram:271",
    "may",
  );
  assert.ok(input);
  assert.equal(input.attachments.length, 1);
  assert.equal(input.attachments[0].name.length, 1024);
  assert.equal(input.attachments[0].mediaType, undefined);
  assert.equal(input.attachments[0].size, undefined);
  assert.ok(input.attachments[0].id.length <= 256);
  validateChannelInput(input);

  const records = new Map();
  const store = {
    get: (id) => records.get(id),
    put: async (record) => {
      records.set(record.id, record);
    },
    values: () => [...records.values()],
  };
  const controller = new AbortController();
  const received = [];
  let pollCount = 0;
  const adapter = new TelegramAdapter(
    { enabled: true, allowUsers: ["991"] },
    "271:token_value",
    async (url) => {
      const textUrl = String(url);
      if (textUrl.endsWith("/getMe")) {
        return new Response(JSON.stringify({ ok: true, result: { id: 271, is_bot: true, username: "may" } }));
      }
      if (textUrl.endsWith("/getWebhookInfo")) {
        return new Response(JSON.stringify({ ok: true, result: { url: "" } }));
      }
      pollCount += 1;
      if (pollCount === 1) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: [
              {
                update_id: 99,
                message: {
                  message_id: 1,
                  from: { id: 991, is_bot: false },
                  chat: { id: 991, type: "private" },
                  text: "poison",
                  entities: "malformed-not-an-array",
                },
              },
              {
                update_id: 100,
                message: {
                  message_id: 2,
                  from: { id: 991, is_bot: false },
                  chat: { id: 991, type: "private" },
                  text: "hello",
                  document: { file_id: "f1", file_name: "z".repeat(2000), mime_type: "m".repeat(500) },
                },
              },
              {
                update_id: 101,
                message: {
                  message_id: 3,
                  from: { id: 991, is_bot: false },
                  chat: { id: 991, type: "private" },
                  text: "after-poison",
                },
              },
            ],
          }),
        );
      }
      controller.abort();
      return new Response(JSON.stringify({ ok: true, result: [] }));
    },
    { retryBaseMs: 5 },
  );
  await adapter.run(
    async (item) => {
      validateChannelInput(item);
      received.push(item.text);
    },
    store,
    controller.signal,
  );
  assert.deepEqual(received, ["hello", "after-poison"]);
  assert.equal([...records.values()][0].offset, 102);
});

import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import { ChannelStore, channelTextPages, digest } from "../../dist/delivery/index.js";

test("channelTextPages terminates on strings exceeding limit that end in an unpaired high surrogate", () => {
  const input = `${"a".repeat(64)}\ud800`;
  const pages = channelTextPages(input, 64);
  assert.ok(pages.length >= 2);
  assert.ok(pages.every((page) => page.length <= 64));
  assert.equal(pages.map((page) => page.slice(page.indexOf("\n") + 1)).join(""), input);

  const longer = `${"b".repeat(100)}\ud83d`;
  const longerPages = channelTextPages(longer, 64);
  assert.equal(longerPages.map((page) => page.slice(page.indexOf("\n") + 1)).join(""), longer);
});

test("ChannelStore recovers cleanly after a rejected put without poisoning subsequent writes or close", async (t) => {
  const directory = await createTestDirectory(t, "gateway/store-recovery");
  const path = join(directory, "channels.jsonl");
  const store = await ChannelStore.open(path);
  t.after(() => store.close());

  await assert.rejects(
    store.put({
      kind: "cursor",
      id: "not-a-valid-hex-id",
      offset: 0,
    }),
    /Invalid channel record id/,
  );

  const valid = {
    kind: "cursor",
    id: digest("cursor-after-invalid"),
    offset: 7,
  };
  await store.put(valid);
  assert.deepEqual(store.get(valid.id), valid);

  await assert.rejects(
    store.put({
      kind: "cursor",
      id: digest("bad-offset"),
      offset: -1,
    }),
    /Invalid channel cursor/,
  );

  const second = {
    kind: "cursor",
    id: digest("cursor-after-second-invalid"),
    offset: 9,
  };
  await store.put(second);
  assert.deepEqual(store.get(second.id), second);

  await store.remove([valid.id]);
  assert.equal(store.get(valid.id), undefined);
  assert.deepEqual(store.get(second.id), second);
  await store.close();

  const persisted = await ChannelStore.inspect(path);
  assert.deepEqual(persisted, [second]);
});

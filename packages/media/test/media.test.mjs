import assert from "node:assert/strict";
import { createTestDirectory, testOutputRoot } from "@sortedyuan/test-support";
import { withFileAccess } from "@sortedyuan/may/storage";
import { mkdir, mkdtemp, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import sharp from "sharp";
import { FileMediaStore, displayParts, readEmbeddedImage, imageAttachment } from "../dist/index.js";
import { imageSource } from "@sortedyuan/test-support/image";

test("concurrent image verification and saving keep the image readable", async () => {
  const source = await imageSource();
  const base = join(testOutputRoot, "media", "media-tests");
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(join(base, "concurrent-"));
  const writer = new FileMediaStore(directory);
  const reader = new FileMediaStore(directory);
  const saved = await writer.save(source);
  const reads = Array.from({ length: 8 }, async () => {
    for (let index = 0; index < 32; index++) {
      const image = await reader.verify(saved);
      assert.equal(image.width, 64);
      assert.equal(image.height, 32);
    }
  });
  const writes = (async () => {
    for (let index = 0; index < 16; index++) assert.equal((await writer.save(source)).path, saved.path);
  })();
  const results = await Promise.allSettled([...reads, writes]);
  for (const result of results) assert.equal(result.status, "fulfilled", result.reason?.stack);
  assert.deepEqual(await readFile(saved.path), Buffer.from(source.data, "base64"));
});

test("verify waits for exclusive file access before resolving or reading the target path", async (t) => {
  const source = await imageSource();
  const directory = await createTestDirectory(t, "media/verify-lock-order");
  const writer = new FileMediaStore(directory);
  const reader = new FileMediaStore(directory);
  const saved = await writer.save(source);
  const stagedPath = `${saved.path}.staged`;

  let notifyLocked;
  const locked = new Promise((resolve) => {
    notifyLocked = resolve;
  });

  const verifyTask = (async () => {
    await locked;
    return reader.verify(saved);
  })();

  await withFileAccess(saved.path, "exclusive", async () => {
    await rename(saved.path, stagedPath);
    try {
      notifyLocked();
      await delay(50);
    } finally {
      await rename(stagedPath, saved.path);
    }
  });

  const verified = await verifyTask;
  assert.equal(verified.width, 64);
  assert.equal(verified.height, 32);
});

test("图片校验、稳定附件标识和文件保存", async () => {
  const source = await imageSource();
  const image = await readEmbeddedImage(source);
  assert.equal(image.width, 64);
  assert.equal(image.height, 32);
  const base = join(testOutputRoot, "media", "media-tests");
  await mkdir(base, { recursive: true });
  const store = new FileMediaStore(await mkdtemp(join(base, "files-")));
  const saved = await store.save(source);
  assert.deepEqual(await readFile(saved.path), Buffer.from(source.data, "base64"));
  assert.equal((await store.save(source)).path, saved.path);
  assert.equal((await store.verify(saved)).width, 64);
  const parts = displayParts([
    { type: "text", text: "before" },
    { type: "image", source },
    { type: "text", text: "after" },
  ]);
  assert.deepEqual(
    parts.map((part) => part.type),
    ["text", "image", "text"],
  );
  assert.equal(JSON.stringify(parts).includes(source.data), false);
  await assert.rejects(readEmbeddedImage({ ...source, mediaType: "image/jpeg" }), /MIME/);
  await assert.rejects(readEmbeddedImage({ ...source, data: "invalid!" }), /base64/);
  assert.throws(() => imageAttachment({ type: "url", url: "file:///etc/passwd" }), /HTTP/);
  const avif = await sharp(image.data).avif().toBuffer();
  assert.equal(
    (await readEmbeddedImage({ type: "base64", mediaType: "image/avif", data: avif.toString("base64") })).width,
    64,
  );
});

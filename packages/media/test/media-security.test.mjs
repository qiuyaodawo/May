import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { createTestDirectory } from "@sortedyuan/test-support";
import { displayParts, FileMediaStore, imageAttachment } from "../dist/index.js";
import { imageSource } from "@sortedyuan/test-support/image";

test("PROV-14: imageAttachment blocks SSRF targets and strips query tokens from display URLs", () => {
  for (const blocked of [
    "http://127.0.0.1/a.png",
    "http://localhost/a.png",
    "http://169.254.169.254/latest/meta-data",
    "http://10.0.0.1/a.png",
    "http://172.16.0.5/a.png",
    "http://192.168.1.1/a.png",
    "http://[::1]/a.png",
    "http://[::ffff:127.0.0.1]/a.png",
    "http://[fe80::1]/a.png",
    "http://service.internal/a.png",
  ]) {
    assert.throws(() => imageAttachment({ type: "url", url: blocked }), /private, loopback, or link-local/);
  }

  const publicUrl = "https://cdn.example.com/images/photo.png?token=signed-secret#frag";
  const attachment = imageAttachment({ type: "url", url: publicUrl });
  assert.equal(attachment.url, "https://cdn.example.com/images/photo.png");
  const displayed = displayParts([{ type: "image", source: { type: "url", url: publicUrl } }]);
  assert.equal(displayed[0].type, "image");
  assert.equal(displayed[0].image.url, "https://cdn.example.com/images/photo.png");
});

test("PROV-14: FileMediaStore.save validates URL before invoking MediaReader and verify enforces directory containment and MIME match", async (t) => {
  const directory = await createTestDirectory(t, "media/security");
  const outside = await createTestDirectory(t, "media/outside");
  const source = await imageSource();

  let readerInvoked = false;
  const store = new FileMediaStore(directory, async () => {
    readerInvoked = true;
    return { data: Buffer.from(source.data, "base64"), mediaType: "image/png", width: 64, height: 32 };
  });

  await assert.rejects(store.save({ type: "url", url: "file:///etc/passwd" }), /HTTP\(S\)/);
  await assert.rejects(store.save({ type: "url", url: "http://127.0.0.1/secret.png" }), /private, loopback/);
  assert.equal(readerInvoked, false, "MediaReader must not be invoked for rejected URL sources");

  const saved = await store.save(source);
  assert.equal((await store.verify(saved)).mediaType, "image/png");
  await assert.rejects(store.verify({ ...saved, mediaType: "" }), /MIME type does not match/);
  await assert.rejects(store.verify({ ...saved, id: "" }), /path does not match its identity/);

  const outsidePath = join(outside, "escape.png");
  await writeFile(outsidePath, Buffer.from(source.data, "base64"));
  await assert.rejects(store.verify({ ...saved, path: outsidePath }), /inside the media store directory/);

  const jpegBytes = await sharp(Buffer.from(source.data, "base64")).jpeg().toBuffer();
  await writeFile(saved.path, jpegBytes);
  await assert.rejects(store.verify(saved), /MIME type does not match/);
});

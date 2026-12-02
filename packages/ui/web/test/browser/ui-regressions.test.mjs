import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { chromium } from "playwright";
import { createTestDirectory, until } from "@sortedyuan/test-support";
import { startUiServer } from "@sortedyuan/ui-client/server";
import { webUiAssets } from "../../dist/assets.js";

const IMAGE_ID = "a".repeat(64);
// Valid 1x1 RGBA PNG inlined here to avoid cross-package relative test imports.
const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test(
  "Web UI regressions: MCP invalid URL form (UI-7), image URL scheme guard (UI-9), in-page image lightbox (UI-10), busy/command DOM preservation (UI-13), change-preview zero-hunk fallback and resize lostpointercapture",
  { timeout: 90_000 },
  async (t) => {
    const root = await createTestDirectory(t, "web-ui/ui-regressions");
    const pngBytes = Buffer.from(PNG_1X1_BASE64, "base64");

    let revision = 1;
    let busy = false;
    const executedCommands = [];
    const listeners = new Set();
    let forms = [
      {
        id: "mcp-bad-url",
        title: "外部授权请求",
        detail: "测试恶意 URL",
        mode: "url",
        editable: false,
        value: "{}",
        url: "javascript:alert(1)",
      },
    ];

    const host = {
      hostId: "ui-regression-host",
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async snapshot() {
        return {
          version: 1,
          hostId: "ui-regression-host",
          revision,
          product: { id: "regression", title: "Regressions", subtitle: "", resourceKind: "session", suggestions: [] },
          resources: [
            { id: "s1", kind: "session", title: "Session 1", status: busy ? "running" : "idle", updatedAt: 1 },
          ],
          selectedId: "s1",
          activeId: "s1",
          blocks: [
            {
              id: "b-user",
              kind: "user",
              text: "看看这几张图",
              content: [
                { type: "text", text: "看看这几张图" },
                { type: "image", image: { id: "bad-js", mediaType: "image/png", url: "javascript:alert(1)" } },
                {
                  type: "image",
                  image: { id: "bad-cred", mediaType: "image/png", url: "https://user:pass@example.com/a.png" },
                },
              ],
            },
            {
              id: "b-assistant",
              kind: "assistant",
              text: "这里是图片结果",
              reasoning: "内部推理细节",
              runId: "run-1",
              status: "completed",
              content: [
                { type: "text", text: "这里是图片结果" },
                { type: "image", image: { id: IMAGE_ID, mediaType: "image/png" } },
              ],
            },
          ],
          forkPoints: [
            {
              id: "fp-1",
              sessionId: "s1",
              runId: "run-1",
              blockId: "b-assistant",
              createdAt: 1,
              userPreview: "看看这几张图",
              assistantPreview: "这里是图片结果",
              available: true,
            },
          ],
          interactions: [],
          commands: busy
            ? ["run.cancel", "mcp.respond"]
            : ["message.submit", "session.fork", "changes.view", "mcp.respond"],
          panels: [],
          choices: [],
          controls: {
            inputCommand: "console.execute",
            responseCommand: "mcp.respond",
            cancelCommand: "run.cancel",
            busy,
            forms,
          },
        };
      },
      async media(_selected, id) {
        if (id !== IMAGE_ID) throw new Error("Not found");
        return { mediaType: "image/png", data: pngBytes };
      },
      async execute(command) {
        executedCommands.push(command);
        if (command.name === "mcp.respond") {
          forms = forms.filter((item) => item.id !== command.args.id);
          revision += 1;
          for (const listener of listeners) listener();
        }
        return {};
      },
    };

    const token = randomBytes(32).toString("hex");
    const server = await startUiServer({
      host,
      assets: await webUiAssets("Regressions", "session", { browserLogin: true }),
      token,
      browserLogin: true,
      port: 0,
    });
    const browser = await chromium.launch({ headless: true, artifactsDir: root });
    t.after(async () => {
      await browser.close();
      await server.close();
    });

    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.goto(server.createLoginUrl());
    await page.waitForFunction(() => document.querySelector("may-image .reply-image")?.naturalWidth === 1);

    // 1. UI-7: invalid MCP URL form renders inline error without crashing render(), and Decline button works
    assert.deepEqual(pageErrors, []);
    const formErrorText = await page.locator(".command-form").textContent();
    assert.match(formErrorText ?? "", /MCP URL 无效/u);
    assert.equal(await page.locator('.command-form a[href^="javascript:"]').count(), 0);
    await page.locator(".command-form button", { hasText: "拒绝" }).click();
    await until(t, () => executedCommands.some((c) => c.name === "mcp.respond" && c.args.action === "decline"));
    await until(t, async () => (await page.locator(".command-form").count()) === 0);

    // 2. UI-9: unsafe/credentialed attachment.url values are rejected and never assigned to <img src> or <a href>
    const userContentText = (await page.locator('.message-user[data-id="b-user"]').textContent()) ?? "";
    assert.match(userContentText, /图片链接无效/u);
    assert.equal(await page.locator('.message-user img, .message-user a[href^="javascript:"]').count(), 0);

    // 3. UI-10: clicking "查看原图" button opens in-page modal lightbox (no popup navigation)
    let popupOpened = false;
    page.on("popup", () => {
      popupOpened = true;
    });
    await page.getByRole("button", { name: "查看原图" }).click();
    await page.waitForSelector(".image-lightbox-dialog[open]");
    const lightboxSrc = await page.locator(".image-lightbox-img").getAttribute("src");
    assert.match(lightboxSrc ?? "", /^blob:/u);
    assert.equal(popupOpened, false, "Viewing original image must use in-page lightbox instead of window popup");
    await page.locator(".image-lightbox-dialog button", { hasText: "关闭" }).click();
    await until(t, async () => (await page.locator(".image-lightbox-dialog[open]").count()) === 0);

    // 4. UI-13: toggling busy/commands (including changes.view removal) updates action buttons in-place without recreating <may-image> or collapsing <details>
    const changesBtn = page.locator('.message-assistant[data-id="b-assistant"] .reply-version-actions button', {
      hasText: "本轮文件变化",
    });
    assert.equal(await changesBtn.isVisible(), true);
    await page.evaluate(() => {
      const details = document.querySelector('.message-assistant[data-id="b-assistant"] details.reasoning');
      if (details) details.open = true;
      window.__savedMayImage = document.querySelector('.message-assistant[data-id="b-assistant"] may-image');
      window.__savedDetails = details;
    });
    busy = true;
    revision += 1;
    for (const listener of listeners) listener();
    await until(t, async () => {
      const forkBtn = page.locator('.message-assistant[data-id="b-assistant"] .reply-version-actions button', {
        hasText: "创建分支",
      });
      return (await forkBtn.count()) === 1 && (await forkBtn.isDisabled()) && (await changesBtn.isHidden());
    });
    const preserved = await page.evaluate(() => {
      const img = document.querySelector('.message-assistant[data-id="b-assistant"] may-image');
      const details = document.querySelector('.message-assistant[data-id="b-assistant"] details.reasoning');
      return {
        sameImageNode: img !== null && img === window.__savedMayImage,
        sameDetailsNode: details !== null && details === window.__savedDetails,
        stillOpen: details?.open === true,
      };
    });
    assert.deepEqual(preserved, { sameImageNode: true, sameDetailsNode: true, stillOpen: true });

    // 5. a3d720f regressions: changePreviewRenderer zero-hunk fallback & resize-handle lostpointercapture
    const regressions = await page.evaluate(async () => {
      const { changePreviewRenderer } = await import("/webui/change-preview.js");
      const zeroHunkPayload = JSON.stringify({
        status: "ready",
        path: "empty.txt",
        diff: "--- a/empty.txt\n+++ b/empty.txt\n",
      });
      const el = changePreviewRenderer({
        id: "t1",
        kind: "tool",
        text: "",
        presentation: { kind: "maybecode.change-preview", version: 1, text: zeroHunkPayload },
      });
      const usedFallbackPre =
        el.querySelector("pre.tool-content") !== null && el.querySelector("pre.diff-content") === null;

      const handle = document.querySelector(".resize-handle");
      let resizingDuringDrag = false;
      let resizingAfterLostCapture = true;
      if (handle) {
        handle.setPointerCapture = () => {};
        handle.releasePointerCapture = () => {};
        handle.dispatchEvent(new PointerEvent("pointerdown", { button: 0, pointerId: 1, clientX: 260, bubbles: true }));
        resizingDuringDrag = document.body.classList.contains("is-resizing");
        handle.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1, bubbles: true }));
        resizingAfterLostCapture = document.body.classList.contains("is-resizing");
      }
      return { usedFallbackPre, resizingDuringDrag, resizingAfterLostCapture };
    });
    assert.deepEqual(regressions, {
      usedFallbackPre: true,
      resizingDuringDrag: true,
      resizingAfterLostCapture: false,
    });
    assert.deepEqual(pageErrors, []);
  },
);

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { realpath } from "node:fs/promises";
import { createTestDirectory } from "@sortedyuan/test-support";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { InMemorySessionCatalog } from "@sortedyuan/may/session/catalog";
import { MaybeCodeWorkspace } from "../dist/workspace.js";
import { parseMaybeCodeArgs } from "../dist/args.js";
import { startMaybeCodeWebUI } from "../dist/web-ui.js";

test("MaybeCode web entry serves browser-only modules and preserves session guards", async (t) => {
  assert.equal(parseMaybeCodeArgs(["--ui", "web", "--port", "0"]).port, 0);
  assert.equal(parseMaybeCodeArgs(["--ui", "web", "--ready-json"]).readyJson, true);
  assert.throws(() => parseMaybeCodeArgs(["--port", "3940"]), /requires --ui web/);
  assert.throws(() => parseMaybeCodeArgs(["--ready-json"]), /requires --ui web/);
  const workspace = await realpath(await createTestDirectory(t, "maybecode/web-ui"));
  const app = await MaybeCodeWorkspace.open({
    git: false,
    workspace,
    model: {
      async *stream() {
        yield { type: "response.completed", message: { role: "assistant", content: [{ type: "text", text: "Done" }] } };
      },
    },
    store: new InMemorySessionStore(),
    catalog: new InMemorySessionCatalog(),
    autoResume: false,
    requestRecording: "off",
  });
  const token = "fixture-token-0123456789abcdef012345";
  const server = await startMaybeCodeWebUI(app, { token, port: 0 });
  t.after(() => server.close());
  const page = await fetch(server.url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /data-kind="session"/);
  for (const path of [
    "/app.css",
    "/app.js",
    "/webui/index.js",
    "/webui/components.js",
    "/webui/markdown.js",
    "/ui/client.js",
    "/ui/protocol.js",
  ]) {
    const response = await fetch(server.url + path);
    assert.equal(response.status, 200, path);
    assert.ok(!(await response.text()).includes('from "node:'), path);
  }
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const state = await (await fetch(server.url + "/api/ui/snapshot", { headers })).json();
  assert.equal(state.product.id, "maybecode");
  assert.ok(state.commands.includes("message.submit"));
  assert.ok(!state.commands.includes("team.apply"));
  const response = await fetch(server.url + "/api/ui/commands", {
    method: "POST",
    headers,
    body: JSON.stringify({
      version: 1,
      hostId: state.hostId,
      requestId: "new",
      name: "session.new",
      targetId: state.selectedId,
      expectedActiveId: state.activeId,
      args: {},
    }),
  });
  assert.equal(response.status, 200);
  assert.notEqual((await response.json()).selectedId, state.selectedId);
});

test(
  "runMaybeCodeWebUI --ready-json emits structured ready line and shuts down cleanly on stdin EOF",
  { timeout: 30_000 },
  async (t) => {
    const workspace = await realpath(await createTestDirectory(t, "maybecode/ready-json"));
    const token = "ready-json-fixture-token-0123456789ab";
    const script = `
    import { InMemorySessionStore } from "@sortedyuan/may/session";
    import { InMemorySessionCatalog } from "@sortedyuan/may/session/catalog";
    import { MaybeCodeWorkspace } from "./dist/workspace.js";
    import { runMaybeCodeWebUI } from "./dist/web-ui.js";
    const app = await MaybeCodeWorkspace.open({
      git: false,
      workspace: process.env.TEST_WORKSPACE,
      model: { async *stream() { yield { type: "response.completed", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } }; } },
      store: new InMemorySessionStore(),
      catalog: new InMemorySessionCatalog(),
      autoResume: false,
      requestRecording: "off",
    });
    await runMaybeCodeWebUI(app, { port: 0, readyJson: true, write: (text) => process.stdout.write(text) });
  `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      cwd: new URL("..", import.meta.url),
      env: { ...process.env, MAYBECODE_CONTROL_TOKEN: token, TEST_WORKSPACE: workspace },
      stdio: ["pipe", "pipe", "pipe"],
    });
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    });

    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    const ready = await new Promise((resolveReady, rejectReady) => {
      let buf = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        buf += chunk;
        const idx = buf.indexOf("\n");
        if (idx >= 0) {
          const line = buf.slice(0, idx).trim();
          try {
            resolveReady(JSON.parse(line));
          } catch (error) {
            rejectReady(error);
          }
        }
      });
      child.once("exit", (code) => rejectReady(new Error(`Exited before ready (code=${code}): ${stderr}`)));
    });

    assert.equal(ready.type, "maybecode.web.ready");
    assert.match(ready.url, /^http:\/\/127\.0\.0\.1:\d+$/u);
    assert.equal(typeof ready.hostId, "string");
    assert.equal(ready.workspace, workspace);

    const snapRes = await fetch(`${ready.url}/api/ui/snapshot`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(snapRes.status, 200);

    const exitCode = await new Promise((resolveExit) => {
      child.once("exit", (code) => resolveExit(code));
      child.stdin.end();
    });
    assert.equal(exitCode, 0, stderr);
  },
);

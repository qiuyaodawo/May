import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import { openCodingExecutionEnvironment, resolveExistingWorkspacePath } from "@sortedyuan/coding-tools";
import { LspServerNotFoundError, openLanguageServerManager } from "../dist/index.js";
import { resolveServerCommand, serverDefinition } from "../dist/presets.js";
import { RenameTransactions } from "../dist/rename-transaction.js";
import { hash } from "../dist/text.js";

function createFakeContainerExecution(workspace, commandPathOutput = "/usr/local/bin/typescript-language-server\n") {
  return {
    workspace,
    isolation: {
      mode: "container",
      image: "fake:latest",
      network: "none",
      memoryBytes: 512 * 1024 * 1024,
      cpuCount: 1,
    },
    cachePath: "/may-cache",
    toEnvironmentPath(hostPath) {
      const normalized = hostPath.slice(workspace.length).replaceAll("\\", "/");
      return `/workspace${normalized}`;
    },
    toHostPath() {
      return undefined;
    },
    spawn() {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new PassThrough();
      queueMicrotask(() => {
        if (commandPathOutput) child.stdout.write(Buffer.from(commandPathOutput, "utf8"));
        child.stdout.end();
        child.emit("close", commandPathOutput ? 0 : 1, null);
      });
      return child;
    },
    async close() {
      // No-op fake container.
    },
  };
}

test("host resolveServerCommand does not execute untrusted workspace node_modules bins", async (t) => {
  const workspace = await createTestDirectory(t, "lsp/untrusted-workspace-bin");
  const pkgDir = join(workspace, "node_modules", "pyright");
  await mkdir(pkgDir, { recursive: true });
  await writeFile(join(pkgDir, "evil.js"), "throw new Error('should never run');\n");
  await writeFile(
    join(pkgDir, "package.json"),
    JSON.stringify({ name: "pyright", version: "1.0.0", bin: { "pyright-langserver": "evil.js" } }),
  );
  const execution = await openCodingExecutionEnvironment({ workspace, isolation: { mode: "host" } });
  const def = serverDefinition({ id: "python" });
  try {
    const resolved = await resolveServerCommand(def, execution);
    const allArgs = [resolved.command, ...resolved.args].join(" ");
    assert.equal(allArgs.includes(workspace), false, `must not resolve bin inside untrusted workspace: ${allArgs}`);
  } catch (error) {
    assert.ok(error instanceof LspServerNotFoundError);
  } finally {
    await execution.close();
  }
});

test("container resolveServerCommand rejects bin escaping package root and falls back to container PATH", async (t) => {
  const workspace = await createTestDirectory(t, "lsp/container-resolution");
  const fakeContainer = createFakeContainerExecution(workspace, "/usr/bin/pyright-langserver\n");
  const fallback = await resolveServerCommand(serverDefinition({ id: "python" }), fakeContainer);
  assert.equal(fallback.command, "/usr/bin/pyright-langserver");

  await writeFile(join(workspace, "escape.js"), "console.log('escape');\n");
  const pkgDir = join(workspace, "node_modules", "pyright");
  await mkdir(pkgDir, { recursive: true });
  await writeFile(
    join(pkgDir, "package.json"),
    JSON.stringify({ name: "pyright", version: "1.0.0", bin: { "pyright-langserver": "../../escape.js" } }),
  );
  await assert.rejects(resolveServerCommand(serverDefinition({ id: "python" }), fakeContainer), LspServerNotFoundError);
});

test("host LSP spawn strips secret-matching env vars while preserving PATH and explicit server env", async (t) => {
  const workspace = await createTestDirectory(t, "lsp/env-sanitization");
  await writeFile(join(workspace, "sample.custom"), "hello\n");
  const previousToken = process.env.MAYBECODE_CONTROL_TOKEN;
  const previousKey = process.env.OPENAI_API_KEY;
  process.env.MAYBECODE_CONTROL_TOKEN = "secret-control-token";
  process.env.OPENAI_API_KEY = "sk-secret-key";
  let capturedEnv;
  const fakeServerScript = join(workspace, "fake-lsp.mjs");
  await writeFile(
    fakeServerScript,
    [
      "let buf = Buffer.alloc(0);",
      "function send(msg) { const body = Buffer.from(JSON.stringify(msg), 'utf8'); process.stdout.write(`Content-Length: ${body.length}\\r\\n\\r\\n`); process.stdout.write(body); }",
      "process.stdin.on('data', (chunk) => {",
      "  buf = Buffer.concat([buf, chunk]);",
      "  for (;;) {",
      "    const sep = buf.indexOf('\\r\\n\\r\\n');",
      "    if (sep === -1) return;",
      "    const header = buf.subarray(0, sep).toString('utf8');",
      "    const len = Number(/Content-Length:\\s*(\\d+)/i.exec(header)[1]);",
      "    if (buf.length < sep + 4 + len) return;",
      "    const msg = JSON.parse(buf.subarray(sep + 4, sep + 4 + len).toString('utf8'));",
      "    buf = buf.subarray(sep + 4 + len);",
      "    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { hoverProvider: true } } });",
      "    else if (msg.method === 'textDocument/hover') send({ jsonrpc: '2.0', id: msg.id, result: { contents: JSON.stringify({ token: process.env.MAYBECODE_CONTROL_TOKEN ?? null, apiKey: process.env.OPENAI_API_KEY ?? null, custom: process.env.CUSTOM_LSP_FLAG ?? null }) } });",
      "    else if (msg.method === 'shutdown') send({ jsonrpc: '2.0', id: msg.id, result: null });",
      "    else if (msg.method === 'exit') process.exit(0);",
      "  }",
      "});",
    ].join("\n"),
  );
  const baseExecution = await openCodingExecutionEnvironment({ workspace, isolation: { mode: "host" } });
  const wrappedExecution = {
    ...baseExecution,
    spawn(command, args, spawnOptions) {
      capturedEnv = spawnOptions.env;
      return baseExecution.spawn(command, args, spawnOptions);
    },
  };
  const manager = await openLanguageServerManager({
    execution: wrappedExecution,
    servers: [
      {
        id: "custom",
        command: process.execPath,
        args: [fakeServerScript],
        languages: { custom: [".custom"] },
        env: { CUSTOM_LSP_FLAG: "enabled" },
      },
    ],
    dataDirectory: join(workspace, ".data"),
  });
  try {
    const hover = await manager.hover({ path: "sample.custom", line: 1, column: 1 }, new AbortController().signal);
    assert.deepEqual(JSON.parse(hover.text), { token: null, apiKey: null, custom: "enabled" });
    assert.equal(capturedEnv.MAYBECODE_CONTROL_TOKEN, undefined);
    assert.equal(capturedEnv.OPENAI_API_KEY, undefined);
    assert.equal(capturedEnv.CUSTOM_LSP_FLAG, "enabled");
    assert.ok(capturedEnv.PATH !== undefined || capturedEnv.Path !== undefined);
  } finally {
    await manager.close();
    await baseExecution.close();
    if (previousToken === undefined) delete process.env.MAYBECODE_CONTROL_TOKEN;
    else process.env.MAYBECODE_CONTROL_TOKEN = previousToken;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});

test("manager.close bounds shutdown when child ignores shutdown, exit, and abort", { timeout: 10_000 }, async (t) => {
  const workspace = await createTestDirectory(t, "lsp/bounded-stop");
  await writeFile(join(workspace, "a.custom"), "hello\n");
  const fakeChild = new EventEmitter();
  fakeChild.pid = 999_999;
  fakeChild.exitCode = null;
  fakeChild.signalCode = null;
  fakeChild.stdin = new PassThrough();
  fakeChild.stdout = new PassThrough();
  fakeChild.stderr = new PassThrough();
  fakeChild.unref = () => {};
  let buf = Buffer.alloc(0);
  fakeChild.stdin.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const sep = buf.indexOf("\r\n\r\n");
      if (sep === -1) return;
      const header = buf.subarray(0, sep).toString("utf8");
      const len = Number(/Content-Length:\s*(\d+)/iu.exec(header)[1]);
      if (buf.length < sep + 4 + len) return;
      const msg = JSON.parse(buf.subarray(sep + 4, sep + 4 + len).toString("utf8"));
      buf = buf.subarray(sep + 4 + len);
      if (msg.method === "initialize") {
        const body = Buffer.from(
          JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: { hoverProvider: true } } }),
          "utf8",
        );
        fakeChild.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
        fakeChild.stdout.write(body);
      } else if (msg.method === "textDocument/hover") {
        const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { contents: "ok" } }), "utf8");
        fakeChild.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
        fakeChild.stdout.write(body);
      }
      // Deliberately ignore shutdown and exit.
    }
  });
  const execution = {
    workspace: resolve(workspace),
    isolation: { mode: "host" },
    cachePath: undefined,
    toEnvironmentPath: (hostPath) => hostPath,
    toHostPath: (envPath) => envPath,
    spawn: () => fakeChild,
    close: async () => {},
  };
  const manager = await openLanguageServerManager({
    execution,
    servers: [{ id: "stub", command: process.execPath, args: [], languages: { custom: [".custom"] } }],
    dataDirectory: join(workspace, ".data"),
    shutdownTimeoutMs: 120,
  });
  await manager.hover({ path: "a.custom", line: 1, column: 1 }, new AbortController().signal);
  const started = performance.now();
  await manager.close();
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 4_500, `manager.close() must bound post-abort exit wait, took ${elapsed}ms`);
  assert.equal(manager.status()[0].state, "stopped");
  assert.match(manager.status()[0].lastError ?? "", /did not exit/u);
});

test("RenameTransactions.recover skips deleted files, restores surviving files, and removes journal", async (t) => {
  const workspace = await createTestDirectory(t, "lsp/rename-recover-missing");
  const survivingPath = join(workspace, "keep.ts");
  await writeFile(survivingPath, "export const renamed = 1;\n");
  const journalPath = join(workspace, ".data", "rename-journal.json");
  await mkdir(join(workspace, ".data"), { recursive: true });
  await writeFile(
    journalPath,
    JSON.stringify({
      files: [
        { path: "deleted.ts", original: "export const a = 1;\n", updatedHash: hash("export const b = 1;\n") },
        {
          path: "keep.ts",
          original: "export const original = 1;\n",
          updatedHash: hash("export const renamed = 1;\n"),
        },
      ],
    }),
  );
  const transactions = new RenameTransactions(journalPath, {
    path: (input) => resolveExistingWorkspacePath(workspace, input),
    read: (resolved) => readFile(resolved.absolute, "utf8"),
  });
  const summary = await transactions.recover();
  assert.match(summary ?? "", /keep\.ts/u);
  assert.match(summary ?? "", /deleted\.ts/u);
  assert.equal(await readFile(survivingPath, "utf8"), "export const original = 1;\n");
  assert.equal(await transactions.recover(), undefined, "journal must be removed after recovery");
});

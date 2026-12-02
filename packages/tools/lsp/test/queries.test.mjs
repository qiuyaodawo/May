import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { createCodingTool, openCodingExecutionEnvironment } from "@sortedyuan/coding-tools";
import { createTestDirectory, until } from "@sortedyuan/test-support";
import { createLspTools, createRenamePreview, openLanguageServerManager } from "../dist/index.js";

const require = createRequire(import.meta.url);

function context(signal, toolCallId = "test") {
  return { signal, toolCallId, idempotencyKey: toolCallId, runId: "test", step: 1, report() {} };
}

async function fixture(t, id, options = {}) {
  let execution;
  let manager;
  t.after(async () => {
    try {
      await manager?.close();
    } finally {
      await execution?.close();
    }
  });
  const workspace = await createTestDirectory(t, `lsp-${id}-queries`);
  execution = await openCodingExecutionEnvironment({ workspace, isolation: { mode: "host" } });
  const typescript = id === "typescript";
  const packageName = typescript ? "typescript-language-server" : "pyright";
  const script = join(
    dirname(require.resolve(`${packageName}/package.json`)),
    typescript ? "lib/cli.mjs" : "langserver.index.js",
  );
  manager = await openLanguageServerManager({
    execution,
    servers: [
      {
        id,
        command: process.execPath,
        args: [script, "--stdio"],
        ...(typescript
          ? { initializationOptions: { tsserver: { path: require.resolve("typescript/lib/tsserver.js") } } }
          : {}),
      },
    ],
    dataDirectory: join(workspace, ".data"),
    diagnosticsTimeoutMs: 15000,
    ...options,
  });
  return { workspace, manager };
}

test("real TypeScript server returns navigation and non-mutating edit previews", { timeout: 120000 }, async (t) => {
  const { workspace, manager } = await fixture(t, "typescript");
  await writeFile(join(workspace, "tsconfig.json"), '{"compilerOptions":{"strict":true},"include":["*.ts"]}');
  const contents = [
    "interface Speaker { speak(): string }",
    "class PersonalSpeaker implements Speaker { speak( ){return 'hi'} }",
    "function greet() { return 'hi'; }",
    "function caller() { return greet(); }",
    "class MissingSpeaker implements Speaker {}",
    "",
  ].join("\n");
  await writeFile(join(workspace, "main.ts"), contents);
  await mkdir(join(workspace, "unindexed"));
  await writeFile(join(workspace, "unindexed", "usage.ts"), "greet();\n");
  const tools = createLspTools(manager);
  const run = (name, input) => {
    const tool = tools.find((tool) => tool.name === name);
    return tool.execute(tool.parse(input), context(t.signal));
  };

  const implementations = await run("lsp_implementation", { path: "main.ts", line: 1, symbol: "Speaker" });
  assert.ok(implementations.locations.some((entry) => entry.path === "main.ts" && entry.line === 2));
  const position = { path: "main.ts", line: 3, symbol: "greet" };
  const hierarchy = await run("lsp_call_hierarchy", { ...position, direction: "incoming" });
  assert.ok(hierarchy.items.some((entry) => entry.calls.some((call) => call.name === "caller")));
  const formatting = await run("lsp_formatting", { path: "main.ts" });
  assert.ok(formatting.edits.length > 0);
  assert.equal(formatting.preview.status, "ready");
  assert.equal(await readFile(join(workspace, "main.ts"), "utf8"), contents);
  await until(t, async () => {
    const result = await manager.diagnostics("main.ts", t.signal);
    return result.items.some((item) => item.code === "2420");
  });
  const actions = await run("lsp_code_actions", { path: "main.ts", line: 5, symbol: "MissingSpeaker", preview: true });
  assert.ok(
    actions.actions.some((action) =>
      action.files?.some((file) => file.status === "ready" && file.diff.includes("speak()")),
    ),
  );
  assert.equal(await readFile(join(workspace, "main.ts"), "utf8"), contents);
  const references = await run("lsp_references", position);
  assert.match(references.completenessWarning, /unindexed\/usage\.ts:1:1/u);
  const rename = await createRenamePreview(manager, { ...position, newName: "welcome" }, "rename", t.signal);
  assert.match(rename.completenessWarning, /unindexed\/usage\.ts:1:1/u);
});

test("deferred Pyright feedback reports a diagnostic once across repeated mutations", { timeout: 20000 }, async (t) => {
  const { workspace, manager } = await fixture(t, "python", { inlineDiagnosticsMs: 1 });
  await writeFile(join(workspace, "pyrightconfig.json"), '{"typeCheckingMode":"strict"}');
  const write = createCodingTool("write", { cwd: workspace, fileFeedback: manager.fileFeedback });
  async function awaitFeedback() {
    return until(t, async () => {
      const result = await manager.takeDeferredDiagnostics("main.py", t.signal);
      return result.status === "pending" ? undefined : result;
    });
  }
  const first = await write.execute({ path: "main.py", content: 'count: int = "wrong"\n' }, context(t.signal));
  assert.equal(first.diagnostics.status, "pending");
  const result = await awaitFeedback();
  assert.equal(result.status, "complete", result.reason);
  assert.equal(result.items.length, 1);
  const second = await write.execute({ path: "main.py", content: '\ncount: int = "wrong"\n' }, context(t.signal));
  const repeated = second.diagnostics.status === "pending" ? await awaitFeedback() : second.diagnostics;
  assert.equal(repeated.status, "complete", repeated.reason);
  assert.deepEqual(repeated.items, []);
});

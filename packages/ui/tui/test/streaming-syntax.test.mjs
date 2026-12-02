import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import {
  DEFAULT_DARK_THEME,
  DEFAULT_LIGHT_THEME,
  Markdown,
  StreamingMarkdown,
  StreamingMarkdownStream,
  WorkspaceDiffViewer,
  computeMarkdownTailHeal,
  healStreamingMarkdownInline,
  highlightSyntax,
  inferSyntaxLanguageFromPath,
  renderDiff,
  renderTerminalMarkdown,
  splitPendingMarkdownMarker,
  tokenizeSyntax,
} from "../dist/index.js";
import { createCodingToolRendererRegistry } from "@sortedyuan/tui/tool-renderers";

test("holds back incomplete trailing block markers during streaming to prevent flicker", () => {
  assert.deepEqual(splitPendingMarkdownMarker("Paragraph\n---"), { visible: "Paragraph\n", held: "---" });
  assert.deepEqual(splitPendingMarkdownMarker("Paragraph\n==="), { visible: "Paragraph\n", held: "===" });
  assert.deepEqual(splitPendingMarkdownMarker("Hello\n##"), { visible: "Hello\n", held: "##" });
  assert.deepEqual(splitPendingMarkdownMarker("Hello\n-"), { visible: "Hello\n", held: "-" });
  assert.deepEqual(splitPendingMarkdownMarker("Hello\n>"), { visible: "Hello\n", held: ">" });
  assert.deepEqual(splitPendingMarkdownMarker("Hello\n```"), { visible: "Hello\n", held: "```" });
  assert.deepEqual(splitPendingMarkdownMarker("Hello\n## Heading"), { visible: "Hello\n## Heading", held: "" });
});

test("heals unclosed inline markdown formatting without flashing dangling markers", () => {
  assert.equal(healStreamingMarkdownInline("Hello **bold"), "Hello **bold**");
  assert.equal(healStreamingMarkdownInline("Hello *italic"), "Hello *italic*");
  assert.equal(healStreamingMarkdownInline("Run `npm test"), "Run `npm test`");
  assert.equal(healStreamingMarkdownInline("Old ~~strike"), "Old ~~strike~~");
  assert.equal(healStreamingMarkdownInline("See [docs](https://example.com/path"), "See docs");
  assert.equal(healStreamingMarkdownInline("Trailing **"), "Trailing");
  assert.equal(computeMarkdownTailHeal("closed **ok**").append, "");
});

test("caches settled top-level blocks and only re-renders the active streaming tail", () => {
  const stream = new StreamingMarkdownStream({ colors: false });
  stream.append("# Heading\n\nFirst paragraph.\n\nSecond ");
  assert.equal(stream.settledCount, 2);
  const rendersAfterFirst = stream.blockRenderCount;

  stream.append("**bold");
  assert.equal(stream.settledCount, 2);
  // Only the active tail block should have been re-rendered.
  assert.equal(stream.blockRenderCount, rendersAfterFirst + 1);
  const rendered = stream
    .documentLines()
    .map((line) => line.value)
    .join("\n");
  assert.match(rendered, /Second bold/u);

  // A trailing `---` must not turn the previous paragraph into a Setext heading while streaming.
  stream.append("\n---");
  assert.equal(stream.heldMarker, "---");
  const duringDash = stream
    .documentLines()
    .map((line) => line.value)
    .join("\n");
  assert.doesNotMatch(duringDash, /^## /mu);

  // Separate horizontal rule flushes cleanly on finalize.
  stream.update("# Heading\n\nFirst paragraph.\n\nSecond **bold**\n\n---", true);
  assert.equal(stream.heldMarker, "---");
  const finalLines = stream
    .finalize()
    .map((line) => line.value)
    .join("\n");
  assert.equal(stream.heldMarker, "");
  assert.match(finalLines, /────────/u);

  const component = new StreamingMarkdown("Open **bold", { colors: false });
  assert.deepEqual(component.render({ width: 40, height: 4 }).lines, ["Open bold"]);
});

test("renders aligned markdown tables with box borders and column widths", () => {
  const md = ["| Tool | Count | Align |", "| :--- | :---: | ---: |", "| read | 3 | 100 |", "| grep | 12 | 4 |"].join(
    "\n",
  );
  const rendered = renderTerminalMarkdown(md, { colors: false });
  const lines = rendered.split("\n");
  assert.equal(lines.length, 6);
  assert.ok(lines[0].startsWith("┌"));
  assert.ok(lines[0].endsWith("┐"));
  assert.ok(lines[2].startsWith("├"));
  assert.ok(lines[5].startsWith("└"));
  const widths = new Set(lines.map((line) => line.length));
  assert.equal(widths.size, 1, "All table rows must align to the same column width");
  assert.match(lines[3], /│ read │   3   │   100 │/u);
});

test("tokenizes and highlights all supported languages without external dependencies", () => {
  const samples = [
    ["typescript", "const count: number = 42; // comment\nexport function greet(name: string) { return `hi`; }"],
    ["javascript", "const ok = true; /* multi\nline */ console.log(ok);"],
    ["python", 'def add(a: int, b: int) -> int:\n    """doc\n    string"""\n    return a + b # sum'],
    ["rust", 'pub fn main() -> Result<(), String> { let x: usize = 10; println!("ok"); Ok(()) }'],
    ["go", "package main\nfunc run(n int) error { return nil }"],
    ["json", '{"name": "may", "version": 1, "active": true}'],
    ["bash", 'export TOKEN="abc"\nif [ -n "$TOKEN" ]; then echo ok; fi # check'],
    ["yaml", "name: may\nenabled: true # flag\ncount: 3"],
    ["html", '<div class="box"><!-- note -->hello</div>'],
    ["css", "@media screen { .btn { color: #ff00aa; margin: 12px; } }"],
    ["sql", "SELECT id, name FROM users WHERE active = 1 -- query"],
    ["diff", "@@ -1 +1 @@\n-old\n+new"],
  ];

  for (const [lang, source] of samples) {
    const tokens = tokenizeSyntax(source, lang);
    const plain = tokens.map((line) => line.map((token) => token.text).join("")).join("\n");
    assert.equal(plain, source, `Round-trip plain text failed for ${lang}`);
    const highlighted = highlightSyntax(source, { language: lang, theme: DEFAULT_DARK_THEME });
    assert.equal(stripVTControlCharacters(highlighted.join("\n")), source);
    assert.ok(
      highlighted.some((line) => line.includes("\x1b[")),
      `Expected ANSI styling for ${lang}`,
    );
  }

  assert.equal(inferSyntaxLanguageFromPath("src/app.tsx"), "typescript");
  assert.equal(inferSyntaxLanguageFromPath("scripts/deploy.sh"), "bash");
  assert.equal(inferSyntaxLanguageFromPath("Cargo.toml"), undefined);
});

test("integrates syntax highlighting into fenced code blocks, read tool, edit hunks, and WorkspaceDiffViewer", () => {
  const fenced = new Markdown("```ts\nconst answer = 42;\n```", {
    theme: DEFAULT_LIGHT_THEME.markdown,
    syntaxTheme: DEFAULT_LIGHT_THEME.syntax,
  }).render({ width: 60, height: 10 });
  assert.ok(fenced.lines.some((line) => stripVTControlCharacters(line).includes("┌─ code [ts]")));
  assert.ok(
    fenced.lines.some(
      (line) => line.includes("\x1b[") && stripVTControlCharacters(line).includes("const answer = 42;"),
    ),
  );

  const registry = createCodingToolRendererRegistry();
  const readDoc = registry.renderDocument(
    {
      id: "read-1",
      kind: "tool",
      runId: "run-1",
      step: 1,
      call: { id: "read-1", name: "read", input: { path: "src/index.ts" } },
      status: "completed",
      streamedOutput: "",
      progress: [],
      output: { path: "src/index.ts", startLine: 1, endLine: 1, totalLines: 1, content: "export const value = 1;" },
      timestamp: 1,
    },
    { expanded: true, maximumOutputCharacters: 4000, theme: DEFAULT_DARK_THEME },
  );
  assert.ok(readDoc.some((line) => line.value.includes("\x1b[95;1mexport")));

  const diffLines = renderDiff(
    "@@ -1,2 +1,2 @@\n const keep = 1;\n-const msg = 'old';\n+const msg = 'new';",
    DEFAULT_DARK_THEME,
    { path: "src/a.ts", intraLine: true },
  );
  // Context line is syntax highlighted, and paired -/+ lines emphasize changed word with bold+underline (;1;4m).
  assert.ok(diffLines.some((line) => line.value.includes("const") && line.value.includes("\x1b[")));
  assert.ok(diffLines.some((line) => line.value.includes(";1;4m")));

  const viewer = new WorkspaceDiffViewer(
    {
      title: "Changes",
      uncommitted: true,
      files: [
        {
          path: "src/a.ts",
          status: "modified",
          binary: false,
          additions: 1,
          deletions: 1,
          patch: "@@ -1,2 +1,2 @@\n const keep = 1;\n-const msg = 'old';\n+const msg = 'new';",
        },
      ],
    },
    { theme: DEFAULT_DARK_THEME, onClose() {} },
  );
  viewer.handleKey({ key: "enter", ctrl: false, alt: false, shift: false, meta: false });
  const viewerOutput = viewer.render({ width: 80, height: 14 }).lines.join("\n");
  assert.ok(viewerOutput.includes(";1;4m"));
});

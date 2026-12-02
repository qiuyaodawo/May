import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { NodeTerminalDriver, Panel, TerminalImageSupport, Text, createNodeTerminal } from "../dist/index.js";

function flushImmediate() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("TerminalImageSupport and terminal drivers ignore malformed CSI cell-size responses without throwing (UI-3)", async (t) => {
  const prevProtocol = process.env.MAY_IMAGE_PROTOCOL;
  process.env.MAY_IMAGE_PROTOCOL = "sixel";
  t.after(() => {
    if (prevProtocol === undefined) delete process.env.MAY_IMAGE_PROTOCOL;
    else process.env.MAY_IMAGE_PROTOCOL = prevProtocol;
  });

  const output = new PassThrough();
  const support = new TerminalImageSupport(output, true);
  assert.equal(support.consume("\x1b[6;20;10t"), true);
  assert.deepEqual(support.cellSize, { width: 10, height: 20 });

  assert.doesNotThrow(() => support.consume("\x1b[6;0;0t"));
  assert.equal(support.cellSize, undefined);

  assert.equal(support.consume("\x1b[6;20;10t"), true);
  assert.doesNotThrow(() => support.consume("\x1b[6;9999;9999t"));
  assert.equal(support.cellSize, undefined);

  // Driver survives malformed CSI 6;0;0t response and keeps reading normal keys
  const input = new PassThrough();
  const driverOutput = new PassThrough();
  const driver = new NodeTerminalDriver({ input, output: driverOutput, requireTTY: false });
  const keys = [];
  driver.onKey((stroke) => keys.push(stroke));
  driver.start();
  t.after(() => driver.close());

  input.write("\x1b[6;0;0t");
  input.write("a");
  await flushImmediate();
  assert.ok(keys.some((k) => k.key === "a"));
});

test("NodeTerminalDriver and createNodeTerminal register and clean up process exit restoration listeners (UI-6)", async () => {
  const baselineListeners = process.listenerCount("exit");
  const input = new PassThrough();
  const output = new PassThrough();
  let written = "";
  output.on("data", (chunk) => {
    written += chunk.toString("utf8");
  });
  const rawModes = [];
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (mode) => {
    rawModes.push(mode);
  };
  output.isTTY = true;

  const driver = new NodeTerminalDriver({ input, output, requireTTY: false });
  driver.start();
  assert.equal(process.listenerCount("exit"), baselineListeners + 1);
  driver.enterAlternateScreen();
  driver.close();
  assert.equal(process.listenerCount("exit"), baselineListeners);
  assert.ok(written.includes("\x1b[?2004l"));
  assert.ok(written.includes("\x1b[?1049l"));
  assert.deepEqual(rawModes, [true, false]);

  // createNodeTerminal alternate-screen view also registers & removes its exit listener
  const viewInput = new PassThrough();
  const viewOutput = new PassThrough();
  viewInput.isTTY = true;
  viewInput.setRawMode = () => undefined;
  viewOutput.isTTY = true;
  viewOutput.columns = 80;
  viewOutput.rows = 24;
  const terminal = createNodeTerminal({ input: viewInput, output: viewOutput });
  const beforeView = process.listenerCount("exit");
  terminal.renderView("hello view");
  assert.equal(process.listenerCount("exit"), beforeView + 1);
  terminal.closeView();
  assert.equal(process.listenerCount("exit"), beforeView);
  await terminal.close();
  assert.equal(process.listenerCount("exit"), beforeView);
});

test("BracketedPasteDecoder recovers immediately on Ctrl+C and caps oversized unterminated pastes (UI-11)", async (t) => {
  const input = new PassThrough();
  const output = new PassThrough();
  const driver = new NodeTerminalDriver({ input, output, requireTTY: false });
  const keys = [];
  driver.onKey((stroke) => keys.push(stroke));
  driver.start();
  t.after(() => driver.close());

  // 1. Unterminated bracketed paste followed by standalone Ctrl+C must exit paste mode and emit Ctrl+C
  input.write("\x1b[200~unterminated paste payload");
  await flushImmediate();
  input.write("\x03");
  await flushImmediate();
  input.write("k");
  await flushImmediate();
  assert.ok(
    keys.some((stroke) => stroke.key === "c" && stroke.ctrl === true),
    "Ctrl+C must escape an unterminated bracketed paste",
  );
  assert.ok(
    keys.some((stroke) => stroke.key === "k"),
    "Subsequent normal keystrokes must work after Ctrl+C escape",
  );

  // 2. Oversized (> 4 MiB) unterminated bracketed paste aborts paste mode cleanly
  keys.length = 0;
  input.write("\x1b[200~");
  const chunk = "a".repeat(512 * 1024);
  for (let i = 0; i < 9; i += 1) input.write(chunk);
  await flushImmediate();
  input.write("z");
  await flushImmediate();
  assert.ok(
    keys.some((stroke) => stroke.key === "z"),
    "Oversized unterminated paste must auto-recover so subsequent keystrokes work",
  );
});

test("Panel titles and node-terminal suggestion menus strip injected terminal escape sequences (UI-14)", async () => {
  const panel = new Panel(new Text("body"), {
    title: "Safe\x1b]52;c;AAAA\x07\x1b[31mTitle\x1b[0m",
  });
  const rendered = panel.render({ width: 40, height: 5 });
  const joined = rendered.lines.join("\n");
  assert.equal(joined.includes("\x1b]52;"), false, "OSC sequence must be stripped from Panel title");
  assert.equal(joined.includes("\x1b[31m"), false, "Injected CSI sequence must be stripped from Panel title");
  assert.match(joined, /Safe.*Title/u);

  // Verify createNodeTerminal strips OSC/CSI from suggestion labels and descriptions
  const input = new PassThrough();
  const output = new PassThrough();
  let rawOutput = "";
  output.on("data", (chunk) => {
    rawOutput += chunk.toString("utf8");
  });
  input.isTTY = true;
  input.setRawMode = () => undefined;
  output.isTTY = true;
  output.columns = 80;
  output.rows = 24;
  const terminal = createNodeTerminal({ input, output });
  const answer = terminal.question("> ", {
    history: false,
    suggestions: () => [
      {
        value: "/safe",
        label: "/safe\x1b]52;c;ZXZpbA==\x07",
        description: "Desc\x1b]8;;https://evil.example\x07Click\x1b]8;;\x07",
      },
    ],
  });
  await flushImmediate();
  input.write("/s");
  await flushImmediate();
  await flushImmediate();
  input.write("\r");
  await answer;
  await terminal.close();

  assert.equal(rawOutput.includes("\x1b]52;"), false, "OSC 52 must be stripped from suggestion label");
  assert.equal(rawOutput.includes("\x1b]8;"), false, "OSC 8 hyperlink must be stripped from suggestion description");
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  DEC_SYNCHRONIZED_OUTPUT_END,
  DEC_SYNCHRONIZED_OUTPUT_START,
  InlineRenderer,
  TuiRuntime,
  createTuiRenderer,
} from "../dist/index.js";

function createFakeTerminal() {
  const writes = [];
  let altScreenEntered = false;
  let started = false;
  let closed = false;
  return {
    writes,
    get altScreenEntered() {
      return altScreenEntered;
    },
    get started() {
      return started;
    },
    get closed() {
      return closed;
    },
    size: { width: 60, height: 12 },
    start() {
      started = true;
    },
    close() {
      closed = true;
    },
    enterAlternateScreen() {
      altScreenEntered = true;
      writes.push("\x1b[?1049h");
    },
    write(value) {
      writes.push(value);
    },
    onKey() {
      return () => {};
    },
    onResize() {
      return () => {};
    },
  };
}

test("InlineRenderer stays on primary screen, wraps frames in DEC 2026 sync output, and commits settled blocks", () => {
  const writes = [];
  const renderer = new InlineRenderer({ write: (value) => writes.push(value) });

  renderer.render(
    { lines: ["live line 1", "live line 2"], cursor: { x: 4, y: 1, visible: true } },
    { width: 40, height: 10 },
  );
  assert.equal(writes.length, 1);
  assert.ok(writes[0].startsWith(DEC_SYNCHRONIZED_OUTPUT_START));
  assert.ok(writes[0].endsWith(DEC_SYNCHRONIZED_OUTPUT_END));
  assert.equal(writes[0].includes("\x1b[?1049h"), false);
  assert.equal(renderer.liveLineCount, 2);

  // Committing a settled block clears the active live region and writes settled lines to stdout.
  assert.equal(renderer.commitBlock("msg-1", ["settled block line"]), true);
  assert.equal(renderer.commitBlock("msg-1", ["settled block line"]), false);
  assert.equal(renderer.committedBlockCount, 1);
  assert.equal(renderer.liveLineCount, 0);
  assert.ok(writes[1].includes("\x1b[0J"));
  assert.ok(writes[1].includes("settled block line\x1b[0m\r\n"));

  // Next render draws the live dock cleanly beneath the committed block.
  renderer.render({ lines: ["dock line"] }, { width: 40, height: 10 });
  assert.equal(renderer.liveLineCount, 1);

  renderer.dispose({ clear: false });
  assert.equal(renderer.liveLineCount, 0);
  assert.ok(writes.at(-1).includes("\x1b[?25h"));
});

test("TuiRuntime renderMode inline avoids alternate screen and fullscreen enters it", () => {
  const inlineTerminal = createFakeTerminal();
  const root = {
    render: () => ({ lines: ["prompt > "] }),
    handleKey: () => false,
  };
  const inlineRuntime = new TuiRuntime({
    terminal: inlineTerminal,
    renderMode: "inline",
    root,
  });
  inlineRuntime.start();
  assert.equal(inlineRuntime.renderMode, "inline");
  assert.equal(inlineTerminal.altScreenEntered, false);
  assert.ok(inlineTerminal.writes.some((chunk) => chunk.includes(DEC_SYNCHRONIZED_OUTPUT_START)));
  inlineRuntime.stop();
  assert.equal(inlineTerminal.closed, true);

  const fullTerminal = createFakeTerminal();
  const fullRuntime = new TuiRuntime({
    terminal: fullTerminal,
    renderer: createTuiRenderer(fullTerminal, { mode: "fullscreen" }),
    root,
  });
  fullRuntime.start();
  assert.equal(fullRuntime.renderMode, "fullscreen");
  assert.equal(fullTerminal.altScreenEntered, true);
  fullRuntime.stop();
});

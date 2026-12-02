import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { TranscriptStore } from "@sortedyuan/tui/transcript";
import { MaybeCodeTerminalView } from "../dist/ui/terminal-view.js";

function typeText(view, text) {
  for (const ch of text) {
    view.handleKey({ key: ch, text: ch, ctrl: false, alt: false, shift: false, meta: false });
  }
}

test("completes @ file mentions above the editor and boosts frecency on selection", async (t) => {
  const view = new MaybeCodeTerminalView({
    store: new TranscriptStore(),
    workspace: "workspace",
    mentionFiles: ["src/index.ts", "src/ui/editor.ts", "README.md"],
    onSubmit() {},
  });
  t.after(() => view.dispose());

  typeText(view, "check @ed");
  await new Promise((resolve) => setImmediate(resolve));
  const withPopup = stripVTControlCharacters(view.render({ width: 80, height: 20 }).lines.join("\n"));
  assert.match(withPopup, /Files/u);
  assert.match(withPopup, /src\/ui\/editor\.ts/u);

  view.handleKey({ key: "tab", ctrl: false, alt: false, shift: false, meta: false });
  const afterComplete = stripVTControlCharacters(view.render({ width: 80, height: 20 }).lines.join("\n"));
  assert.match(afterComplete, /check @src\/ui\/editor\.ts /u);
});

test("attaches pasted local image chips, shows ! / !! shell mode badge, status meter, and toggles /theme", async (t) => {
  const submitted = [];
  const view = new MaybeCodeTerminalView({
    store: new TranscriptStore(),
    workspace: "workspace",
    mentionFiles: [],
    onSubmit(value) {
      submitted.push(value);
    },
  });
  t.after(() => view.dispose());

  // Pasting local image path creates an attachment chip bar.
  view.handleKey({
    key: "paste",
    text: "/tmp/mockup.png",
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
  });
  assert.equal(view.attachments.length, 1);
  assert.equal(view.attachments[0].label, "mockup.png");
  const withChip = stripVTControlCharacters(view.render({ width: 100, height: 20 }).lines.join("\n"));
  assert.match(withChip, /\[img: mockup\.png ×\]/u);

  // Backspace on empty editor removes the last attachment chip cleanly.
  view.handleKey({ key: "backspace", ctrl: false, alt: false, shift: false, meta: false });
  assert.equal(view.attachments.length, 0);

  // Shell mode badge for ! and !! prefixes.
  typeText(view, "!git status");
  const shellView = stripVTControlCharacters(view.render({ width: 100, height: 20 }).lines.join("\n"));
  assert.match(shellView, /! Shell/u);

  for (let i = 0; i < "!git status".length; i++) {
    view.handleKey({ key: "backspace", ctrl: false, alt: false, shift: false, meta: false });
  }
  typeText(view, "!!env");
  const noCtxShellView = stripVTControlCharacters(view.render({ width: 100, height: 20 }).lines.join("\n"));
  assert.match(noCtxShellView, /!! Shell \(no context\)/u);

  // Context usage meter and USD cost in status footer.
  view.setContextUsage({ usedTokens: 5000, maxTokens: 10000 });
  view.setEstimatedCostUsd(0.12);
  const withStatus = stripVTControlCharacters(view.render({ width: 120, height: 20 }).lines.join("\n"));
  assert.match(withStatus, /\[███░░░\] 50%/u);
  assert.match(withStatus, /\$0\.12/u);

  // /theme [dark|light] switches theme on the frontend without calling onSubmit.
  for (let i = 0; i < "!!env".length; i++) {
    view.handleKey({ key: "backspace", ctrl: false, alt: false, shift: false, meta: false });
  }
  typeText(view, "/theme light");
  view.handleKey({ key: "enter", ctrl: false, alt: false, shift: false, meta: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(submitted.length, 0);
  assert.equal(view.currentTheme.name, "maybecode-light");

  typeText(view, "/theme dark");
  view.handleKey({ key: "enter", ctrl: false, alt: false, shift: false, meta: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(view.currentTheme.name, "maybecode-dark");
});

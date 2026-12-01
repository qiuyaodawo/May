import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createTestDirectory } from "@sortedyuan/test-support";
import { resolveDesktopDataDir } from "../dist/main/data-dir.js";
import { WorkspaceRegistry } from "../dist/main/workspace-registry.js";

test("resolveDesktopDataDir isolates development and packaged profiles and honors env override", () => {
  assert.equal(resolveDesktopDataDir({ isPackaged: false, env: {} }), join(homedir(), ".may-dev", "desktop"));
  assert.equal(resolveDesktopDataDir({ isPackaged: true, env: {} }), join(homedir(), ".may", "desktop"));
  const custom = join(homedir(), "custom-may-desktop");
  assert.equal(resolveDesktopDataDir({ isPackaged: true, env: { MAYBECODE_DESKTOP_DATA_DIR: custom } }), custom);
});

test("WorkspaceRegistry persists workspaces, pins, preferences, uiState and window bounds without tokens", async (t) => {
  const root = await createTestDirectory(t, "maybecode-desktop/registry");
  const dataDir = join(root, "data");
  const wsA = join(root, "alpha");
  const wsB = join(root, "beta");
  const fakeBin = join(root, "maybecode-bin.js");
  await mkdir(wsA, { recursive: true });
  await mkdir(wsB, { recursive: true });
  await writeFile(fakeBin, "// stub\n", "utf8");

  const registry = await WorkspaceRegistry.open(dataDir);
  await assert.rejects(() => registry.addManaged(fakeBin), /文件夹/);

  const first = await registry.addManaged(wsA);
  const deduped = await registry.addManaged(wsA);
  assert.equal(deduped.id, first.id);

  const second = await registry.addManaged(wsB);
  assert.equal(registry.listManaged().length, 2);

  await registry.togglePin(first.id);
  assert.equal(registry.listManaged()[0]?.id, first.id);
  assert.equal(registry.listManaged()[0]?.pinned, true);

  const prefs = await registry.updatePreferences({ maxActiveHosts: 99, closeToTray: true });
  assert.equal(prefs.maxActiveHosts, 8);
  assert.equal(prefs.closeToTray, true);
  assert.equal(prefs.maybecodeBin, undefined);

  await assert.rejects(() => registry.setMaybeCodeBinary(wsA), /文件/);
  const withBin = await registry.setMaybeCodeBinary(fakeBin);
  assert.equal(withBin.maybecodeBin, fakeBin);

  const clampedLow = await registry.updatePreferences({ maxActiveHosts: 0 });
  assert.equal(clampedLow.maxActiveHosts, 1);
  assert.equal(clampedLow.maybecodeBin, fakeBin);

  const cleared = await registry.setMaybeCodeBinary(undefined);
  assert.equal(cleared.maybecodeBin, undefined);

  await registry.setUiState("may.ui.theme.v1", JSON.stringify({ mode: "dark", palette: "mono" }));
  await registry.setUiState("may.ui.sidebarWidth.v1", "310");
  await assert.rejects(() => registry.setUiState("arbitrary.token", "secret"), /未登记/);

  await registry.saveWindowBounds({ x: 120, y: 80, width: 1400, height: 900, maximized: true });

  const reopened = await WorkspaceRegistry.open(dataDir);
  assert.equal(reopened.listManaged().length, 2);
  assert.equal(reopened.listManaged()[0]?.id, first.id);
  assert.equal(reopened.listManaged()[0]?.pinned, true);
  assert.deepEqual(reopened.getWindowBounds(), { x: 120, y: 80, width: 1400, height: 900, maximized: true });
  assert.equal(reopened.getPreferences().closeToTray, true);
  assert.equal(reopened.getPreferences().maxActiveHosts, 1);
  assert.equal(reopened.getUiState()["may.ui.sidebarWidth.v1"], "310");

  const rawJson = await readFile(join(dataDir, "workspaces.json"), "utf8");
  assert.ok(!rawJson.includes("token"));
  assert.ok(!rawJson.includes("MAYBECODE_CONTROL_TOKEN"));

  assert.equal(await reopened.removeManaged(second.id), true);
  assert.equal(await reopened.removeManaged("nonexistent"), false);
  assert.equal(reopened.listManaged().length, 1);
});

test("WorkspaceRegistry fails closed on syntax, missing required fields or structural corruption and never overwrites original bytes", async (t) => {
  const cases = [
    ["syntax-error", "{ broken json: true"],
    [
      "bad-version",
      JSON.stringify({ version: 2, workspaces: [], preferences: { maxActiveHosts: 4, closeToTray: false } }),
    ],
    [
      "workspaces-not-array",
      JSON.stringify({ version: 1, workspaces: {}, preferences: { maxActiveHosts: 4, closeToTray: false } }),
    ],
    [
      "malformed-workspace-entry",
      JSON.stringify({
        version: 1,
        workspaces: [{ id: "ws-1" }],
        preferences: { maxActiveHosts: 4, closeToTray: false },
      }),
    ],
    ["missing-preferences", JSON.stringify({ version: 1, workspaces: [] })],
    ["empty-preferences", JSON.stringify({ version: 1, workspaces: [], preferences: {} })],
    ["missing-close-to-tray", JSON.stringify({ version: 1, workspaces: [], preferences: { maxActiveHosts: 4 } })],
    ["bad-preferences", JSON.stringify({ version: 1, workspaces: [], preferences: "oops" })],
  ];
  for (const [label, payload] of cases) {
    const root = await createTestDirectory(t, `maybecode-desktop/corrupt-${label}`);
    const dataDir = join(root, "data");
    await mkdir(dataDir, { recursive: true });
    const configPath = join(dataDir, "workspaces.json");
    await writeFile(configPath, payload, "utf8");

    await assert.rejects(() => WorkspaceRegistry.open(dataDir), /无法读取桌面配置文件/, label);
    assert.equal(await readFile(configPath, "utf8"), payload, `${label}: original file must not be overwritten`);
  }
});

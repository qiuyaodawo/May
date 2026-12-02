import assert from "node:assert/strict";
import { chmod, mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { createTestDirectory } from "@sortedyuan/test-support";
import { MayConfigFileError, MayConfigWriteError, loadMayConfig, updateDefaultMayModel } from "@sortedyuan/may/config";
import { acquireFileLock, acquireFileLockSync, withFileAccess } from "@sortedyuan/may/storage";

const VALID_CONFIG = JSON.stringify(
  {
    defaultModel: "alpha",
    providers: {
      gateway: {
        adapter: "openai-responses",
        apiKey: "test-key",
        baseURL: "https://example.test",
      },
    },
    models: {
      alpha: { provider: "gateway", model: "gpt-4o-mini" },
      beta: { provider: "gateway", model: "gpt-4o" },
    },
  },
  null,
  2,
);

test("CORE-13: loadMayConfig does not leave sidecar .access files on missing paths", async (t) => {
  const root = await createTestDirectory(t, "may/config-missing");
  const missing = join(root, "does-not-exist.json");

  await assert.rejects(loadMayConfig({ path: missing }), MayConfigFileError);
  assert.deepEqual(await readdir(root), []);
});

test("CORE-13: loadMayConfig can read a config file inside a read-only directory", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) {
    t.skip("POSIX directory chmod read-only enforcement is unavailable on Windows/root");
    return;
  }
  const root = await createTestDirectory(t, "may/config-readonly");
  const dir = join(root, "ro");
  const file = join(dir, "config.json");
  await mkdir(dir);
  await writeFile(file, VALID_CONFIG, "utf8");
  await chmod(dir, 0o555);
  t.after(async () => {
    await chmod(dir, 0o755);
  });

  const config = await loadMayConfig({ path: file });
  assert.equal(config.defaultModel, "alpha");
});

test("CORE-13: updateDefaultMayModel preserves non-ELOCKED lock errors and wraps withFileAccess failures in MayConfigWriteError", async (t) => {
  const root = await createTestDirectory(t, "may/config-update-errors");
  const missingDirPath = join(root, "missing-dir", "config.json");
  await assert.rejects(updateDefaultMayModel(missingDirPath, "beta"), (error) => {
    assert.ok(error instanceof MayConfigWriteError);
    assert.doesNotMatch(error.message, /being written by another process/u);
    return true;
  });

  const configPath = join(root, "config.json");
  await writeFile(configPath, VALID_CONFIG, "utf8");
  // Place a directory where the .access marker file must be a regular file so withFileAccess fails.
  await mkdir(`${configPath}.access`);
  await assert.rejects(updateDefaultMayModel(configPath, "beta"), MayConfigWriteError);

  // Re-entrant file access errors must propagate unwrapped with code FILE_ACCESS_REENTRANT.
  const reentrantPath = join(root, "reentrant.json");
  await writeFile(reentrantPath, VALID_CONFIG, "utf8");
  await assert.rejects(
    withFileAccess(reentrantPath, "shared", () => updateDefaultMayModel(reentrantPath, "beta")),
    { code: "FILE_ACCESS_REENTRANT" },
  );
});

test("CORE-13: acquireFileLock and acquireFileLockSync reject symbolic link targets", async (t) => {
  const root = await createTestDirectory(t, "may/file-lock-symlink");
  const target = join(root, "target.txt");
  const link = join(root, "lock-link.lock");
  await writeFile(target, "target", "utf8");

  try {
    await symlink(target, link, "file");
  } catch (error) {
    if (error && (error.code === "EPERM" || error.code === "EACCES")) {
      t.skip("file symlink creation requires elevated privilege on this host");
      return;
    }
    throw error;
  }

  await assert.rejects(acquireFileLock(link), /ELOOP|symbolic link|regular file/iu);
  assert.throws(() => acquireFileLockSync(link), /ELOOP|symbolic link|regular file/iu);
  assert.equal((await readdir(root)).includes("lock-link.lock.owner"), false);
});

import { open, stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import { resolve } from "node:path";
import {
  acquireFileLock,
  FileDurabilityError,
  hasErrorCode,
  withFileAccess,
  writeFileDurable,
} from "@sortedyuan/may/storage";

import { MayConfigFileError, MayConfigParseError, MayConfigValidationError, MayConfigWriteError } from "./errors.js";
import { parseMayConfig } from "./parse.js";
import { resolveMayConfigTargetPath } from "./target-path.js";
import type { MayConfig } from "./types.js";

/** Atomically updates only the top-level defaultModel field.
 * @experimental
 */
export async function updateDefaultMayModel(configPath: string, profile: string): Promise<MayConfig> {
  return updateMayConfig(configPath, (document) => ({ ...document, defaultModel: profile }));
}

type ConfigMutation = (
  document: Readonly<Record<string, unknown>>,
) => Readonly<Record<string, unknown>> | Promise<Readonly<Record<string, unknown>>>;

/** @experimental */
export async function updateMayConfig(configPath: string, mutate: ConfigMutation): Promise<MayConfig> {
  const requestedPath = resolve(configPath);
  let targetPath: string;
  try {
    targetPath = await resolveMayConfigTargetPath(requestedPath);
  } catch (error) {
    throw new MayConfigWriteError(requestedPath, undefined, { cause: error });
  }
  let lock;
  try {
    lock = await acquireFileLock(`${targetPath}.lock`);
  } catch (error) {
    if (hasErrorCode(error, "ELOCKED")) {
      throw new MayConfigWriteError(
        requestedPath,
        `configuration is being written by another process: ${targetPath}.lock`,
        {
          cause: error,
        },
      );
    }
    throw new MayConfigWriteError(requestedPath, undefined, { cause: error });
  }
  try {
    return await withFileAccess(targetPath, "exclusive", () => updateLocked(targetPath, requestedPath, mutate));
  } catch (error) {
    if (
      hasErrorCode(error, "FILE_ACCESS_REENTRANT") ||
      error instanceof MayConfigFileError ||
      error instanceof MayConfigParseError ||
      error instanceof MayConfigValidationError ||
      error instanceof MayConfigWriteError
    ) {
      throw error;
    }
    throw new MayConfigWriteError(requestedPath, undefined, { cause: error });
  } finally {
    await lock.release();
  }
}

async function updateLocked(targetPath: string, requestedPath: string, mutate: ConfigMutation): Promise<MayConfig> {
  const { source, information } = await readConfigSnapshot(targetPath, requestedPath);
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    throw new MayConfigParseError(requestedPath, { cause: error });
  }

  parseMayConfig(value, requestedPath);
  const updatedValue = await mutate(value as Readonly<Record<string, unknown>>);
  const updated = parseMayConfig(updatedValue, requestedPath);
  const output = serializeLike(source, updatedValue);
  try {
    await writeFileDurable(targetPath, output, {
      mode: information.mode & 0o777,
      async beforeReplace() {
        if (!sameSnapshot(information, await stat(targetPath))) {
          throw new MayConfigWriteError(
            requestedPath,
            "the file changed while it was being updated; retry the operation",
          );
        }
      },
    });
  } catch (error) {
    if (!(error instanceof FileDurabilityError)) throw error;
    throw new MayConfigWriteError(
      requestedPath,
      "the configuration file was replaced on disk, but directory synchronization failed",
      { cause: error.cause ?? error, replaced: true },
    );
  }
  return updated;
}

async function readConfigSnapshot(
  targetPath: string,
  requestedPath: string,
): Promise<{
  source: string;
  information: Stats;
}> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(targetPath, "r");
    const before = await handle.stat();
    const source = await handle.readFile("utf8");
    const information = await handle.stat();
    if (!sameSnapshot(before, information)) {
      throw new MayConfigWriteError(requestedPath, "the file changed while it was being read; retry the operation");
    }
    return { source, information };
  } catch (error) {
    if (error instanceof MayConfigWriteError) throw error;
    throw new MayConfigFileError(requestedPath, { cause: error });
  } finally {
    await handle?.close();
  }
}

function serializeLike(source: string, value: Readonly<Record<string, unknown>>): string {
  const indentation = /\r?\n([ \t]+)"/u.exec(source)?.[1];
  let output = indentation === undefined ? JSON.stringify(value) : JSON.stringify(value, null, indentation);
  if (source.includes("\r\n")) output = output.replace(/\n/gu, "\r\n");
  if (/\r?\n$/u.test(source)) {
    output += source.endsWith("\r\n") ? "\r\n" : "\n";
  }
  return output;
}

function sameSnapshot(before: Stats, after: Stats): boolean {
  return (
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs &&
    (before.ino === 0 || after.ino === 0 || before.ino === after.ino)
  );
}

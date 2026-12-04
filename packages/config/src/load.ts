import { access, constants as fsConstants, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { hasErrorCode, withFileAccess } from "@sortedyuan/may/storage";
import { MayConfigFileError, MayConfigParseError } from "./errors.js";
import { parseMayConfig } from "./parse.js";
import { resolveMayConfigTargetPath } from "./target-path.js";
import type { LoadMayConfigOptions, MayConfig } from "./types.js";

/** @experimental */
export function getDefaultMayConfigPath(): string {
  return join(homedir(), ".may", "config.json");
}

/** @experimental */
export async function loadMayConfig(options: LoadMayConfigOptions = {}): Promise<MayConfig> {
  const path = options.path === undefined ? getDefaultMayConfigPath() : resolve(options.path);
  let source: string;

  try {
    const targetPath = await resolveMayConfigTargetPath(path);
    await access(targetPath, fsConstants.R_OK);
    source = await readConfigSource(targetPath);
  } catch (error) {
    throw new MayConfigFileError(path, { cause: error });
  }

  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    throw new MayConfigParseError(path, { cause: error });
  }

  return parseMayConfig(value, path);
}

async function readConfigSource(targetPath: string): Promise<string> {
  try {
    return await withFileAccess(targetPath, "shared", () => readFile(targetPath, "utf8"));
  } catch (error) {
    if (hasErrorCode(error, "EACCES") || hasErrorCode(error, "EPERM") || hasErrorCode(error, "EROFS")) {
      return readFile(targetPath, "utf8");
    }
    throw error;
  }
}

import { lstat, readlink, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { hasErrorCode } from "../storage/index.js";

const MAX_SYMLINK_DEPTH = 40;

/**
 * Resolve a path through symlinks and aliased ancestor directories even when the
 * leaf or intermediate subdirectories do not exist yet.
 */
export async function canonicalizePath(path: string, label = "Path"): Promise<string> {
  let current = resolve(path);
  for (let depth = 0; depth < MAX_SYMLINK_DEPTH; depth += 1) {
    try {
      return await realpath(current);
    } catch (error) {
      if (!hasErrorCode(error, "ENOENT")) throw error;
    }
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) {
        const target = await readlink(current);
        current = resolve(dirname(current), target);
        continue;
      }
    } catch (error) {
      if (!hasErrorCode(error, "ENOENT")) throw error;
    }
    const canonicalParent = await canonicalExistingAncestor(dirname(current), depth, label);
    return join(canonicalParent, basename(current));
  }
  throw new Error(`${label} symbolic link loop or depth exceeded: ${path}`);
}

async function canonicalExistingAncestor(directory: string, depth: number, label: string): Promise<string> {
  if (depth >= MAX_SYMLINK_DEPTH) {
    throw new Error(`${label} directory symbolic link loop or depth exceeded: ${directory}`);
  }
  try {
    return await realpath(directory);
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) throw error;
  }
  try {
    const info = await lstat(directory);
    if (info.isSymbolicLink()) {
      const target = await readlink(directory);
      return canonicalExistingAncestor(resolve(dirname(directory), target), depth + 1, label);
    }
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) throw error;
  }
  const parent = dirname(directory);
  if (parent === directory) return directory;
  return join(await canonicalExistingAncestor(parent, depth, label), basename(directory));
}

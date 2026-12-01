import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Resolves the local desktop state directory.
 * Development runs default to `~/.may-dev/desktop` so installed state in `~/.may/desktop` stays isolated.
 */
export function resolveDesktopDataDir(
  options: { readonly isPackaged?: boolean; readonly env?: NodeJS.ProcessEnv } = {},
): string {
  const env = options.env ?? process.env;
  const override = env.MAYBECODE_DESKTOP_DATA_DIR?.trim();
  if (override) return resolve(override);
  const rootName = options.isPackaged ? ".may" : ".may-dev";
  return join(homedir(), rootName, "desktop");
}

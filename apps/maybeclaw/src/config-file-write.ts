import { resolveMayConfigTargetPath } from "@sortedyuan/config";
import { FileDurabilityError, writeFileDurable } from "@sortedyuan/may/storage";

export { resolveMayConfigTargetPath as resolveConfigTargetPath };

export interface DurableReplaceOptions {
  readonly mode?: number;
}

export class PostRenameDurabilityError extends Error {
  constructor(
    readonly targetPath: string,
    cause: unknown,
  ) {
    super(`配置已写入但目录持久化同步失败：${targetPath}`, { cause });
    this.name = "PostRenameDurabilityError";
  }
}

export async function writeDurableIfUnchanged(
  targetPath: string,
  contents: string,
  verifyUnchanged: () => Promise<void>,
  options: DurableReplaceOptions = {},
): Promise<void> {
  try {
    await writeFileDurable(targetPath, contents, { mode: options.mode ?? 0o600, beforeReplace: verifyUnchanged });
  } catch (error) {
    if (error instanceof FileDurabilityError) throw new PostRenameDurabilityError(targetPath, error.cause);
    throw error;
  }
}

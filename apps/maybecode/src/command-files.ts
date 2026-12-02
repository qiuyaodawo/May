import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { hasErrorCode } from "@sortedyuan/may/storage";

export async function commandFilePath(root: string, relativePath: string): Promise<string> {
  const segments = relativePath.split(/[\\/]/u);
  if (
    isAbsolute(relativePath) ||
    segments.some(
      (part) =>
        !part ||
        /[:\u0000]|[. ]$/u.test(part) ||
        (process.platform === "win32" && /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part)),
    )
  ) {
    throw new Error(`Expected a workspace-relative path: ${relativePath}`);
  }
  const normalized = segments.join("/").toLowerCase();
  if (segments.some((part) => part.toLowerCase() === ".git") || normalized.startsWith(".may/permission-rules.json")) {
    throw new Error(`Protected workspace path: ${relativePath}`);
  }
  let path = await realpath(root);
  for (const segment of segments) {
    path = join(path, segment);
    const info = await fileInfo(path);
    if (info?.isSymbolicLink() || (info?.isFile() && info.nlink > 1)) {
      throw new Error(`Workspace path uses a link: ${relativePath}`);
    }
  }
  return path;
}

export async function fileInfo(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

export async function readCommandFile(path: string, maxBytes: number): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink > 1) throw new Error(`Expected a regular file: ${path}`);
    const bytes = Buffer.alloc(maxBytes + 1);
    let size = 0;
    while (size <= maxBytes) {
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size, null);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    if (size > maxBytes) throw new Error(`File exceeds ${maxBytes} bytes: ${path}`);
    return bytes.toString("utf8", 0, size);
  } finally {
    await handle.close();
  }
}

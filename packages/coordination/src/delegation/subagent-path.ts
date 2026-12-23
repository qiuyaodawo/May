import { posix } from "node:path";

/** 统一的相对路径写法：规范化正斜杠、无前导 "./"；Windows 上比较不区分大小写。 */
export function normalizeRelative(path: string): string {
  const normalized = posix.normalize(path.replace(/\\/gu, "/")).replace(/^\.\//u, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

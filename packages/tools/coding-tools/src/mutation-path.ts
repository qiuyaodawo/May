import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { CodingToolError } from "./errors.js";
import { isMissingPathError } from "./missing-path.js";

export async function mutationPath(cwd: string, input: string, allowMissingParents = false) {
  const delta = relative(resolve(cwd), resolve(cwd, input));
  if (delta === "" || delta === ".." || delta.startsWith(`..${sep}`) || isAbsolute(delta)) {
    throw new CodingToolError("CODING_TOOL_PATH_OUTSIDE_WORKSPACE", `Invalid workspace file path: ${input}`);
  }
  const parts = delta.split(sep);
  if (
    parts.some(
      (part) =>
        /[:\u0000]/u.test(part) ||
        part.toLowerCase() === ".git" ||
        (process.platform === "win32" &&
          (/[ .]$/u.test(part) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part))),
    )
  ) {
    throw new CodingToolError("CODING_TOOL_PATH_OUTSIDE_WORKSPACE", `Invalid workspace file path: ${input}`);
  }
  let absolute = await realpath(cwd);
  let exists = false;
  const missingParents: string[] = [];
  for (const [index, part] of parts.entries()) {
    absolute = resolve(absolute, part);
    const leaf = index === parts.length - 1;
    const info = await lstat(absolute).catch((error: unknown) => {
      if ((leaf || allowMissingParents) && isMissingPathError(error)) return undefined;
      throw error;
    });
    if (info === undefined) {
      if (!leaf) missingParents.push(absolute);
      continue;
    }
    if (info.isSymbolicLink() || (leaf ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())) {
      throw new CodingToolError("CODING_TOOL_UNSAFE_PATH", `Unsafe workspace file path: ${input}`);
    }
    if (leaf) exists = true;
  }
  return { absolute, relative: parts.join("/"), exists, missingParents };
}

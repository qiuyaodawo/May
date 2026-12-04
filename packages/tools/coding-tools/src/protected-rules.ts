import { posix } from "node:path";
import { parsePatch } from "diff";

function pathKey(path: string): string {
  const key = path.replace(/\\/gu, "/").replace(/\/+$/u, "").toLowerCase();
  return key === "." ? "" : key;
}

/** @experimental */
export function isProtectedRulesPath(target: string, rules: string): boolean {
  const targetKey = pathKey(target);
  const rulesKey = pathKey(rules);
  return targetKey === rulesKey || targetKey.startsWith(`${rulesKey}.`);
}

/** @experimental */
export function searchTargetsProtectedRules(
  tool: "grep" | "glob",
  input: unknown,
  target: string,
  rules: string,
): boolean {
  if (isProtectedRulesPath(target, rules)) return true;
  const targetKey = pathKey(target);
  const rulesKey = pathKey(rules);
  if (targetKey === pathKey(posix.dirname(rulesKey))) return true;
  const prefix = targetKey === "" ? "" : `${targetKey}/`;
  if (!rulesKey.startsWith(prefix)) return false;
  const hidden = rulesKey
    .slice(prefix.length)
    .split("/")
    .find((part) => part.startsWith("."));
  if (hidden === undefined) return true;
  const parameters = input && typeof input === "object" ? (input as Readonly<Record<string, unknown>>) : {};
  if (tool === "grep") {
    const glob = typeof parameters.glob === "string" ? pathKey(parameters.glob) : "";
    return glob.includes(hidden) || glob.includes("permission-rules");
  }
  if (parameters.includeHidden !== true) return false;
  const pattern = typeof parameters.pattern === "string" ? pathKey(parameters.pattern).replace(/^(?:\.\/)+/gu, "") : "";
  const first = pattern.split("/")[0] ?? "";
  return (
    !pattern.includes("/") ||
    first === "" ||
    first === "." ||
    first === ".." ||
    /[*?[{!]/u.test(first) ||
    first === hidden
  );
}

/** @experimental */
export function permissionMutationPaths(tool: string, input: unknown): readonly string[] {
  if (!input || typeof input !== "object") return [];
  const fields = input as Readonly<Record<string, unknown>>;
  if (tool === "delete") return typeof fields.path === "string" ? [fields.path] : [];
  if (tool === "move") return [fields.from, fields.to].filter((path): path is string => typeof path === "string");
  if (tool !== "apply_patch" || typeof fields.patch !== "string") return [];
  const records = parsePatch(fields.patch);
  const stripPrefix =
    /^diff --git /mu.test(fields.patch) ||
    /^--- (?:a\/[^\r\n]+|\/dev\/null)\r?\n\+\+\+ b\//mu.test(fields.patch) ||
    /^--- a\/[^\r\n]+\r?\n\+\+\+ \/dev\/null/mu.test(fields.patch);
  return [
    ...new Set(
      records
        .flatMap(({ oldFileName, newFileName }) => [oldFileName, newFileName])
        .filter((path): path is string => typeof path === "string" && path !== "" && path !== "/dev/null")
        .map((path) => (stripPrefix ? path.replace(/^[ab]\//u, "") : path)),
    ),
  ];
}

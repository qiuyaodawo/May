import { isAbsolute, parse, posix, relative, resolve, sep } from "node:path";
import { lstat } from "node:fs/promises";
import { canonicalizePath } from "../internal/canonical-path.js";
import { hasErrorCode } from "../storage/index.js";
import type { PermissionCheck, PermissionPolicy } from "./types.js";

/** @experimental */
export interface DeclarativePermissionRule {
  readonly decision: "allow" | "deny" | "ask";
  readonly tool?: string;
  readonly path?: string;
  readonly commandPrefix?: string;
  readonly commandPattern?: RegExp;
}

/** @experimental */
export interface DeclarativePermissionPolicyOptions {
  readonly rules: readonly DeclarativePermissionRule[];
  readonly defaultDecision?: DeclarativePermissionRule["decision"];
  readonly getPaths?: (check: PermissionCheck) => readonly string[];
  readonly getCommand?: (check: PermissionCheck) => string | undefined;
}

/** @experimental */
export function createDeclarativePermissionPolicy(options: DeclarativePermissionPolicyOptions): PermissionPolicy {
  const rules = options.rules.map((rule) => ({ ...rule }));
  const getPaths = options.getPaths ?? inputPaths;
  const getCommand = options.getCommand ?? ((check) => inputString(check.input, "command"));
  const defaultDecision = options.defaultDecision ?? "ask";
  return (check) => {
    let decision: DeclarativePermissionRule["decision"] | undefined;
    for (const rule of rules) {
      if (rule.tool !== undefined && rule.tool !== check.tool.name && !posix.matchesGlob(check.tool.name, rule.tool))
        continue;
      if (rule.path !== undefined) {
        const pattern = rule.path.replaceAll("\\", "/");
        const paths = getPaths(check);
        const matches = (path: string) => posix.matchesGlob(posix.normalize(path.replaceAll("\\", "/")), pattern);
        if (!(rule.decision === "deny" ? paths.some(matches) : paths.length > 0 && paths.every(matches))) continue;
      }
      if (rule.commandPrefix !== undefined || rule.commandPattern !== undefined) {
        const command = getCommand(check)?.trimStart();
        if (command === undefined) continue;
        if (rule.commandPrefix !== undefined && !command.startsWith(rule.commandPrefix)) continue;
        if (rule.commandPattern !== undefined && command.search(rule.commandPattern) === -1) continue;
      }
      if (rule.decision === "deny") return "deny";
      decision ??= rule.decision;
    }
    return decision ?? defaultDecision;
  };
}

/** @experimental */
export interface PlanModePermissionPolicyOptions {
  readonly workspace: string;
  readonly planFile?: string;
  readonly planDirectory?: string;
  readonly readTools?: readonly string[];
  /** Host-approved file-only writers and the complete paths they would modify. */
  readonly writeTools?: Readonly<Record<string, (check: PermissionCheck) => readonly string[]>>;
}

/** @experimental */
export function createPlanModePermissionPolicy(options: PlanModePermissionPolicyOptions): PermissionPolicy {
  const workspace = resolve(options.workspace);
  const planFile = options.planFile === undefined ? undefined : resolve(workspace, options.planFile);
  const planDirectory = options.planDirectory === undefined ? undefined : resolve(workspace, options.planDirectory);
  const readTools = new Set(options.readTools);
  const writeTools = new Map(Object.entries(options.writeTools ?? {}));
  const denied = Object.freeze({
    decision: "deny" as const,
    reason:
      "Plan mode permits read-only tools and edits to the configured plan files. Use a plan file or exit plan mode.",
  });
  return async (check) => {
    const effect = check.tool.workspaceEffect;
    if (effect === "read" || (effect === undefined && readTools.has(check.tool.name))) return "allow";
    const paths = writeTools.get(check.tool.name)?.(check) ?? [];
    if (effect !== "write" || paths.length === 0) return denied;
    const canonicalWorkspace = await canonicalizePath(workspace);
    for (const path of paths) {
      if (path.trim() === "" || path.includes("\0") || path.split(/[\\/]/u).includes("..")) return denied;
      const absolute = resolve(workspace, path);
      if (
        process.platform === "win32" &&
        relative(parse(absolute).root, absolute)
          .split(sep)
          .some((part) => /[:<>|"*?]|[. ]$|^(?:con|aux|nul|prn|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part))
      )
        return denied;
      const insideFile = planFile !== undefined && within(absolute, planFile) && within(planFile, absolute);
      const insideDirectory =
        planDirectory !== undefined && within(planDirectory, absolute) && relative(planDirectory, absolute) !== "";
      const planPath = insideFile ? planFile : insideDirectory ? planDirectory : undefined;
      if (planPath === undefined) return denied;
      const canonicalPlan = await canonicalizePath(planPath);
      if (within(workspace, planPath)) {
        const expectedPlan = resolve(canonicalWorkspace, relative(workspace, planPath));
        if (relative(expectedPlan, canonicalPlan) !== "") return denied;
      }
      const canonical = await canonicalizePath(absolute);
      if (!within(canonicalPlan, canonical)) return denied;
      try {
        const entry = await lstat(absolute);
        if (!entry.isFile() || entry.nlink !== 1) return denied;
      } catch (error) {
        if (!hasErrorCode(error, "ENOENT")) throw error;
      }
    }
    return "allow";
  };
}

function within(root: string, path: string): boolean {
  const child = relative(root, path);
  return child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

function inputPaths(check: PermissionCheck): readonly string[] {
  const path = inputString(check.input, "path");
  return path === undefined ? [] : [path];
}

function inputString(input: unknown, key: string): string | undefined {
  if (typeof input !== "object" || input === null || !Object.hasOwn(input, key)) return undefined;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

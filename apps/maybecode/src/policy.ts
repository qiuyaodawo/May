import type { PermissionCheck, PermissionDecision, PermissionPolicy } from "@sortedyuan/may/permissions";
import { resolveWritableWorkspacePath } from "@sortedyuan/coding-tools";
import { realpath } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";

const CASE_INSENSITIVE_PLATFORM = process.platform === "win32" || process.platform === "darwin";

export type MaybeCodePermissionMode = "default" | "yolo";

const PLAN_READ_TOOLS = new Set([
  "read",
  "glob",
  "grep",
  "fetch",
  "web_search",
  "skill_read",
  "session_history",
  "session_history_search",
  "session_history_read",
  "get_context_remaining",
  "get_goal",
  "lsp_diagnostics",
  "lsp_definition",
  "lsp_references",
  "lsp_hover",
  "lsp_document_symbols",
  "lsp_workspace_symbols",
  "lsp_implementation",
  "lsp_code_actions",
  "lsp_call_hierarchy",
  "lsp_formatting",
]);

async function checkPlanToolAllowed(
  workspace: string,
  planPath: string,
  name: string,
  input: unknown,
): Promise<string | undefined> {
  if (PLAN_READ_TOOLS.has(name)) return undefined;
  const path = stringField(input, "path");
  const normalizedPlan = planPath.replace(/\\/gu, "/");
  if ((name === "write" || name === "edit") && path !== undefined) {
    const target = await resolveWritableWorkspacePath(workspace, path);
    const root = await realpath(workspace);
    if (
      target.relative === normalizedPlan &&
      relative(root, target.absolute) === relative(root, resolve(root, planPath))
    )
      return undefined;
  }
  return `Plan mode permits workspace changes only to ${planPath}. Switch with /mode build or /plan exit.`;
}

export async function enforcePlanTool(
  workspace: string,
  planPath: string,
  name: string,
  input: unknown,
): Promise<void> {
  const reason = await checkPlanToolAllowed(workspace, planPath, name, input);
  if (reason !== undefined) throw new Error(reason);
}

export function parsePermissionMode(value: unknown): MaybeCodePermissionMode {
  if (value === "default" || value === "yolo") return value;
  throw new TypeError('permissionMode must be "default" or "yolo"');
}

export function createCodingPermissionPolicy(
  options: {
    readonly mode?: () => MaybeCodePermissionMode;
    readonly readOnly?: boolean;
    readonly policy?: PermissionPolicy;
    readonly planPath?: () => string | undefined;
    readonly workspace?: string;
    readonly persistent?: { readonly workspace: string; readonly scopeId: string };
  } = {},
): PermissionPolicy {
  const policy = options.policy ?? defaultCodingPermission;
  return async (check) => {
    const planPath = options.planPath?.();
    if (planPath !== undefined && options.workspace !== undefined) {
      const planDenial = await checkPlanToolAllowed(options.workspace, planPath, check.tool.name, check.input);
      if (planDenial !== undefined) return { decision: "deny", reason: planDenial };
    }
    if (
      options.readOnly &&
      ![
        "read",
        "lsp_diagnostics",
        "lsp_definition",
        "lsp_references",
        "lsp_hover",
        "lsp_document_symbols",
        "lsp_workspace_symbols",
        "lsp_implementation",
        "lsp_code_actions",
        "lsp_call_hierarchy",
        "lsp_formatting",
        "glob",
        "grep",
        "skill_read",
        "session_history",
        "session_history_search",
        "session_history_read",
        "get_context_remaining",
        "context_notes",
        "new_context",
        "get_goal",
      ].includes(check.tool.name)
    )
      return "deny";
    let decision = await policy(check);
    if (
      options.persistent &&
      options.policy === undefined &&
      check.tool.name === "web_search" &&
      typeof decision === "object" &&
      decision.decision === "ask"
    ) {
      decision = {
        ...decision,
        persistent: { scopeId: options.persistent.scopeId, description: decision.grantKey ?? "web_search" },
      };
    }
    if (options.persistent && check.tool.name === "fetch" && options.policy === undefined) {
      const url = stringField(check.input, "url");
      if (url !== undefined) {
        const origin = new URL(url).origin;
        decision = {
          decision: "ask",
          grantKey: `network:${origin}`,
          persistent: { scopeId: options.persistent.scopeId, description: `network · ${origin}` },
        };
      }
    }
    if (options.persistent && ["delete", "move", "apply_patch"].includes(check.tool.name)) {
      const root = await realpath(options.persistent.workspace);
      const rules = await resolveWritableWorkspacePath(options.persistent.workspace, ".may/permission-rules.json");
      const rulesLower = relative(root, rules.absolute).replace(/\\/gu, "/").toLowerCase();
      const candidatePaths = extractMutationToolPaths(check.tool.name, check.input);
      for (const candidate of candidatePaths) {
        const target = await resolveWritableWorkspacePath(options.persistent.workspace, candidate);
        const targetLower = relative(root, target.absolute).replace(/\\/gu, "/").toLowerCase();
        if (isProtectedRulesPath(targetLower, rulesLower)) return "deny";
      }
    }
    if (options.persistent && ["read", "edit", "write", "grep", "glob"].includes(check.tool.name)) {
      const path = stringField(check.input, "path");
      if (path !== undefined || check.tool.name === "grep" || check.tool.name === "glob") {
        const target = await resolveWritableWorkspacePath(options.persistent.workspace, path ?? ".");
        const root = await realpath(options.persistent.workspace);
        const normalized = relative(root, target.absolute).replace(/\\/gu, "/");
        const key = CASE_INSENSITIVE_PLATFORM ? normalized.toLowerCase() : normalized;
        const rules = await resolveWritableWorkspacePath(options.persistent.workspace, ".may/permission-rules.json");
        const rulesRelative = relative(root, rules.absolute).replace(/\\/gu, "/");
        const targetLower = normalized.toLowerCase();
        const rulesLower = rulesRelative.toLowerCase();
        if (
          check.tool.name === "grep" || check.tool.name === "glob"
            ? searchTargetsProtectedRules(check.tool.name, check.input, targetLower, rulesLower)
            : isProtectedRulesPath(targetLower, rulesLower)
        )
          return "deny";
        if (
          options.policy === undefined &&
          (check.tool.name === "edit" || check.tool.name === "write") &&
          decision !== "deny" &&
          !(typeof decision === "object" && decision.decision === "deny")
        ) {
          const scoped = typeof decision === "object" ? decision : { decision };
          const persistent = typeof decision === "object" ? decision.persistent : undefined;
          decision = {
            ...scoped,
            grantKey: persistent && typeof decision === "object" ? decision.grantKey : `${check.tool.name}:${key}`,
            persistent: persistent ?? {
              scopeId: options.persistent.scopeId,
              description: `${check.tool.name} · ${root} · ${key}`,
            },
          };
        }
      }
    }
    if (options.mode?.() === "yolo") {
      if (decision === "ask") return "allow";
      if (
        typeof decision === "object" &&
        decision !== null &&
        decision.decision === "ask" &&
        typeof decision.grantKey === "string" &&
        decision.grantKey.trim() !== "" &&
        !decision.requireApproval
      ) {
        return { ...decision, decision: "allow" };
      }
    }
    return decision;
  };
}

function defaultCodingPermission(check: PermissionCheck): PermissionDecision {
  if (
    [
      "read",
      "lsp_diagnostics",
      "lsp_definition",
      "lsp_references",
      "lsp_hover",
      "lsp_document_symbols",
      "lsp_workspace_symbols",
      "lsp_implementation",
      "lsp_code_actions",
      "lsp_call_hierarchy",
      "lsp_formatting",
      "glob",
      "grep",
      "skill_read",
      "session_history",
      "session_history_search",
      "session_history_read",
      "get_context_remaining",
      "context_notes",
      "new_context",
      "get_goal",
      "update_goal",
      "delegate_tasks",
    ].includes(check.tool.name)
  ) {
    // 委派是否被允许由宿主的角色授权决定：只有已注册且宿主授权的角色能被创建，
    // 超出授权范围的委派会在工具执行时失败。显式提供 deny 的自定义策略依然有效。
    return "allow";
  }

  if (check.tool.name === "shell" || check.tool.name === "bash") {
    const command = stringField(check.input, "command");
    return command === undefined ? "ask" : { decision: "ask", grantKey: `${check.tool.name}:${command}` };
  }

  if (check.tool.name === "edit" || check.tool.name === "write") {
    const path = stringField(check.input, "path");
    return path === undefined
      ? "ask"
      : {
          decision: "ask",
          grantKey: `${check.tool.name}:${path}`,
        };
  }

  if (check.tool.name.startsWith("mcp__")) {
    return {
      decision: "ask",
      grantKey: `mcp:${check.tool.name}`,
    };
  }

  if (check.tool.name === "fetch") {
    const url = stringField(check.input, "url");
    return url === undefined ? "ask" : { decision: "ask", grantKey: `network:${new URL(url).origin}` };
  }

  if (check.tool.name === "web_search")
    return { decision: "ask", grantKey: `web-search:${check.tool.permissionVersion ?? "unknown"}` };

  return "ask";
}

function isProtectedRulesPath(targetLower: string, rulesLower: string): boolean {
  return targetLower === rulesLower || targetLower.startsWith(`${rulesLower}.`);
}

function extractMutationToolPaths(toolName: string, input: unknown): readonly string[] {
  if (toolName === "delete") {
    const path = stringField(input, "path");
    return path === undefined ? [] : [path];
  }
  if (toolName === "move") {
    const from = stringField(input, "from");
    const to = stringField(input, "to");
    return [from, to].filter((value): value is string => value !== undefined);
  }
  if (toolName === "apply_patch") {
    const patch = stringField(input, "patch");
    if (patch === undefined) return [];
    const paths = new Set<string>();
    for (const match of patch.matchAll(/^(?:---|\+\+\+)\s+(?:[ab]\/)?([^\t\r\n]+)/gmu)) {
      const candidate = match[1]?.trim();
      if (candidate !== undefined && candidate !== "" && candidate !== "/dev/null") paths.add(candidate);
    }
    for (const match of patch.matchAll(/^diff --git a\/([^\r\n]+?) b\/([^\r\n]+)/gmu)) {
      if (match[1]) paths.add(match[1].trim());
      if (match[2]) paths.add(match[2].trim());
    }
    return [...paths];
  }
  return [];
}

function searchTargetsProtectedRules(
  toolName: "grep" | "glob",
  input: unknown,
  targetLower: string,
  rulesLower: string,
): boolean {
  if (isProtectedRulesPath(targetLower, rulesLower)) return true;
  const rulesDir = dirname(rulesLower).replace(/\\/gu, "/");
  const rulesDirKey = rulesDir === "." ? "" : rulesDir;
  if (targetLower === rulesDirKey) return true;
  const rel =
    targetLower === ""
      ? rulesLower
      : rulesLower.startsWith(`${targetLower}/`)
        ? rulesLower.slice(targetLower.length + 1)
        : undefined;
  if (rel === undefined) return false;
  const segments = rel.split("/");
  const hiddenSegment = segments.find((segment) => segment.startsWith("."));
  if (hiddenSegment === undefined) return true;
  if (toolName === "grep") {
    const globFilter = stringField(input, "glob")?.replace(/\\/gu, "/").toLowerCase();
    return globFilter !== undefined && (globFilter.includes(hiddenSegment) || globFilter.includes("permission-rules"));
  }
  if (!booleanField(input, "includeHidden")) return false;
  const pattern = (stringField(input, "pattern") ?? "")
    .replace(/\\/gu, "/")
    .toLowerCase()
    .replace(/^(?:\.\/)+/gu, "");
  const firstSegment = pattern.split("/")[0] ?? "";
  if (
    pattern.includes("/") &&
    firstSegment !== "" &&
    firstSegment !== "." &&
    firstSegment !== ".." &&
    !/[*?[{!]/u.test(firstSegment) &&
    firstSegment !== hiddenSegment
  )
    return false;
  return true;
}

function booleanField(value: unknown, name: string): boolean {
  if (typeof value !== "object" || value === null || !(name in value)) return false;
  return value[name as keyof typeof value] === true;
}

function stringField(value: unknown, name: string): string | undefined {
  if (typeof value !== "object" || value === null || !(name in value)) {
    return undefined;
  }
  const field = value[name as keyof typeof value];
  return typeof field === "string" && field !== "" ? field : undefined;
}

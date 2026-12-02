import type { PermissionCheck, PermissionDecision, PermissionPolicy } from "@sortedyuan/may/permissions";
import { resolveWritableWorkspacePath } from "@sortedyuan/coding-tools";
import { realpath } from "node:fs/promises";
import { dirname, relative } from "node:path";

const CASE_INSENSITIVE_PLATFORM = process.platform === "win32" || process.platform === "darwin";

export type MaybeCodePermissionMode = "default" | "yolo";

export function parsePermissionMode(value: unknown): MaybeCodePermissionMode {
  if (value === "default" || value === "yolo") return value;
  throw new TypeError('permissionMode must be "default" or "yolo"');
}

export function createCodingPermissionPolicy(
  options: {
    readonly mode?: () => MaybeCodePermissionMode;
    readonly readOnly?: boolean;
    readonly policy?: PermissionPolicy;
    readonly persistent?: { readonly workspace: string; readonly scopeId: string };
  } = {},
): PermissionPolicy {
  const policy = options.policy ?? defaultCodingPermission;
  return async (check) => {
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
    const asks =
      decision === "ask" ||
      (typeof decision === "object" &&
        decision !== null &&
        decision.decision === "ask" &&
        typeof decision.grantKey === "string" &&
        decision.grantKey.trim() !== "");
    if (options.mode?.() === "yolo" && asks && !(typeof decision === "object" && decision.requireApproval)) {
      return typeof decision === "object" ? { ...decision, decision: "allow" } : "allow";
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

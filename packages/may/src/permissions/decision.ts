import {
  canonicalJson,
  endTraceSpan,
  freezeToolInput,
  omitUndefined,
  RunCancelledError,
  traceError,
  type TraceSpan,
} from "../core/index.js";
import type { PermissionCheck, PermissionDecision, PermissionDenial } from "./types.js";

export interface NormalizedDecision {
  decision: "allow" | "deny" | "ask";
  grantKey?: string;
  persistent?: { readonly scopeId: string; readonly description: string };
  requireApproval: boolean;
  reason?: string;
}

export function normalizeDecision(value: PermissionDecision | PermissionDenial): NormalizedDecision {
  if (value === "allow" || value === "deny" || value === "ask") {
    return { decision: value, requireApproval: false };
  }
  if (
    typeof value === "object" &&
    value !== null &&
    (value.decision === "ask" || value.decision === "allow" || value.decision === "deny")
  ) {
    if ("reason" in value && value.decision === "deny") {
      if (typeof value.reason !== "string" || value.reason.trim() === "") throw new TypeError("Invalid denial reason");
      return { decision: "deny", reason: value.reason, requireApproval: false };
    }
    if (!("grantKey" in value)) throw new TypeError("Invalid permission decision");
    if (typeof value.grantKey !== "string" || value.grantKey.trim() === "") {
      throw new TypeError("Invalid session grant key");
    }
    if (value.requireApproval !== undefined && typeof value.requireApproval !== "boolean") {
      throw new TypeError("Invalid requireApproval flag");
    }
    if (value.requireApproval === true && value.decision !== "ask") {
      throw new TypeError("requireApproval is only valid for an ask decision");
    }
    if (value.persistent !== undefined) {
      if (
        typeof value.persistent !== "object" ||
        value.persistent === null ||
        typeof value.persistent.scopeId !== "string" ||
        value.persistent.scopeId.trim() === "" ||
        typeof value.persistent.description !== "string" ||
        value.persistent.description.trim() === ""
      ) {
        throw new TypeError("Invalid persistent permission scope");
      }
    }
    return {
      decision: value.decision,
      grantKey: value.grantKey,
      requireApproval: value.requireApproval === true,
      ...(value.persistent === undefined
        ? {}
        : {
            persistent: Object.freeze({
              scopeId: value.persistent.scopeId,
              description: value.persistent.description,
            }),
          }),
    };
  }
  throw new TypeError(`Invalid permission decision: ${String(value)}`);
}

/** @experimental */
export function permissionDefinitionKey(tool: PermissionCheck["tool"]): string {
  const definition = {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    permissionVersion: tool.permissionVersion,
  };
  const json: unknown = JSON.parse(JSON.stringify(definition));
  return JSON.stringify(JSON.parse(canonicalJson(json)));
}

export function immutableCheck(check: PermissionCheck): PermissionCheck {
  return Object.freeze({
    tool: freezeToolInput(
      omitUndefined({
        name: check.tool.name,
        description: check.tool.description,
        inputSchema: structuredClone(check.tool.inputSchema),
        permissionVersion: check.tool.permissionVersion,
        workspaceEffect: check.tool.workspaceEffect,
      }),
    ),
    input: freezeToolInput(structuredClone(check.input)),
    context: check.context,
  });
}

export function sameScope(left: NormalizedDecision, right: NormalizedDecision): boolean {
  return (
    left.grantKey === right.grantKey &&
    left.persistent?.scopeId === right.persistent?.scopeId &&
    left.requireApproval === right.requireApproval
  );
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new RunCancelledError(toReason(signal.reason));
}

export function toReason(reason: unknown): string | undefined {
  if (typeof reason === "string") return reason;
  if (reason instanceof Error) return reason.message;
  return undefined;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "Unknown permission error";
}

export function endPermissionSpan(span: TraceSpan | undefined, error: unknown, signal: AbortSignal): void {
  endTraceSpan(span, {
    status: signal.aborted || error instanceof RunCancelledError ? "cancelled" : "error",
    error: traceError(error),
  });
}

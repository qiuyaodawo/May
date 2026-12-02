import { FatalToolExecutionError, MayError } from "../core/index.js";

/** @experimental */
export class PermissionDeniedError extends MayError {
  readonly toolName: string;
  declare readonly feedback?: string;

  constructor(toolName: string, options?: { readonly reason?: string; readonly feedback?: string }) {
    super("PERMISSION_DENIED", options?.reason ?? `Permission denied for tool "${toolName}"`);
    this.toolName = toolName;
    if (options?.feedback !== undefined) this.feedback = options.feedback;
  }
}

/** @experimental */
export class PermissionExecutorClosedError extends FatalToolExecutionError {
  constructor(reason?: string) {
    super(reason ?? "Permission executor is closed", { code: "PERMISSION_EXECUTOR_CLOSED" });
    this.name = "PermissionExecutorClosedError";
  }
}

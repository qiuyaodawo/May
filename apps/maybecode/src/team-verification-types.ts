import type { TeamCheckSpec, TeamReport } from "./team-check-spec.js";

export interface Identity {
  readonly taskId: string;
  readonly coordinationId?: string;
  readonly dispatchId?: string;
  readonly turn?: number;
}

export interface StoredTeamReport extends Identity {
  readonly commandId: string;
  readonly report: TeamReport;
  readonly workspaceFingerprint: string;
  readonly evidence: readonly {
    readonly path: string;
    readonly startLine: number;
    readonly endLine: number;
    readonly sha256?: string;
    readonly valid: boolean;
    readonly detail?: string;
  }[];
}

export interface TeamCheckResult extends Identity {
  readonly commandId: string;
  readonly spec: TeamCheckSpec;
  readonly workspaceFingerprint: string;
  readonly afterFingerprint?: string;
  readonly status: "pending" | "passed" | "failed" | "unknown" | "cancelled";
  readonly detail?: string;
  readonly exitCode?: number;
  readonly output?: string;
  readonly reconciliation?: string;
}

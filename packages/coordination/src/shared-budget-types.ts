import {
  resolveUsageTotals,
  type TokenPrices,
  type TokenPriceSchedule,
  type UsageCost,
  type UsagePricer,
} from "@sortedyuan/may/core";
import type { Usage } from "@sortedyuan/may/core";

/** @experimental */
export interface SharedBudgetLimits {
  /** null disables the call-count policy. The local journal still enforces its storage limits. */
  readonly maxModelCalls: number | null;
  readonly maxTotalTokens?: number;
  readonly maxCostUsd?: number;
  readonly tokenPrices?: TokenPrices;
  readonly pricing?: TokenPriceSchedule;
}

/** @experimental */
export interface SharedBudgetOptions {
  readonly usagePricer?: UsagePricer;
}

/** Host-selected upper estimate. Provider output limits must be configured separately.
 * @experimental
 */
export interface ModelReservation {
  readonly totalTokens: number;
  readonly costUsd?: number;
  /** Optional host-supplied attribution for the physical call. */
  readonly taskId?: string;
  /** Capacity that must remain free when admitting this call. */
  readonly retainModelCalls?: number;
  readonly retainTokens?: number;
  readonly retainCostUsd?: number;
}

/** @experimental */
export interface SharedBudgetCall {
  readonly id: string;
  readonly status: "pending" | "settled" | "unknown";
  readonly reservation: ModelReservation;
  readonly usage?: Usage;
  readonly totalTokens?: number;
  readonly costUsd?: number;
  readonly cost?: UsageCost;
  /** 未取得 provider 上报的 usage、按预留值保守估计结账时为 true。 */
  readonly estimated?: boolean;
  readonly exceededReservation?: boolean;
  readonly reconciliation?: string;
}

/** @experimental */
export interface SharedBudgetSnapshot {
  readonly format: 1;
  readonly revision: number;
  readonly id: string;
  readonly limits: SharedBudgetLimits;
  readonly calls: readonly SharedBudgetCall[];
}

/** @experimental */
export interface SharedBudgetTotals {
  readonly modelCalls: number;
  /** Includes pending/unknown reservations; not merely completed calls. */
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly blocked: boolean;
  /**
   * 每次调用都按 provider 上报的 usage 结账时为 true。
   *
   * 按预留值计账的估计值与没有 usage 的调用都会使它变成 false，
   * 因此用量统计不会把估计值当成完整统计。
   */
  readonly usageComplete: boolean;
  readonly costComplete?: boolean;
}

/** 不经过 Model 接口发起的调用的结果。
 * @experimental
 */
export interface ExternalCallResult {
  /** provider 上报的 usage；缺失时按预留值计账并标记为估计值。 */
  readonly usage?: Usage;
}

type BudgetCallState = SharedBudgetCall &
  (
    | { readonly status: "pending" | "unknown" }
    | { readonly status: "settled"; readonly totalTokens: number; readonly costUsd: number }
  );

function assertCallState(call: SharedBudgetCall): asserts call is BudgetCallState {
  if (call.status === "settled" && (call.totalTokens === undefined || call.costUsd === undefined)) {
    throw new Error("Inconsistent shared budget usage");
  }
}

// The format-1 snapshot stores every receipt. Bound its size independently of the request policy.
export const MAX_JOURNAL_CALLS = 10_000;

// A sum such as 0.1 + 0.2 must fit a $0.30 cap. Keep the tolerance relative for very small rates.
export function exceedsUsd(spend: number, limit: number): boolean {
  return spend > limit && spend - limit > 4 * Number.EPSILON * limit;
}

function blocksSettlement(call: SharedBudgetCall, limits: SharedBudgetLimits): boolean {
  if (call.status === "unknown") return true;
  if (call.status === "pending") return false;
  if (limits.maxCostUsd !== undefined && (call.estimated || !call.cost?.complete || call.cost.currency !== "USD"))
    return true;
  if (!call.exceededReservation) return false;
  return (
    (limits.maxTotalTokens !== undefined && (call.totalTokens ?? 0) > call.reservation.totalTokens) ||
    (limits.maxCostUsd !== undefined && exceedsUsd(call.costUsd ?? 0, call.reservation.costUsd ?? 0))
  );
}

/** @experimental */
export function sharedBudgetTotals(snapshot: SharedBudgetSnapshot): SharedBudgetTotals {
  const totals = snapshot.calls.reduce(
    (sum, call) => {
      assertCallState(call);
      return {
        modelCalls: sum.modelCalls + 1,
        totalTokens: sum.totalTokens + (call.status === "settled" ? call.totalTokens : call.reservation.totalTokens),
        costUsd: sum.costUsd + (call.status === "settled" ? call.costUsd : (call.reservation.costUsd ?? 0)),
        blocked: sum.blocked || blocksSettlement(call, snapshot.limits),
      };
    },
    { modelCalls: 0, totalTokens: 0, costUsd: 0, blocked: false },
  );
  return {
    ...totals,
    usageComplete: snapshot.calls.every(
      (call) => call.status === "settled" && call.estimated !== true && resolveUsageTotals(call.usage).complete,
    ),
    costComplete: snapshot.calls.every(
      (call) =>
        call.status === "settled" &&
        call.estimated !== true &&
        call.cost?.complete === true &&
        call.cost.currency === "USD",
    ),
    blocked:
      totals.blocked ||
      (snapshot.limits.maxModelCalls !== null && totals.modelCalls > snapshot.limits.maxModelCalls) ||
      (snapshot.limits.maxTotalTokens !== undefined && totals.totalTokens > snapshot.limits.maxTotalTokens) ||
      (snapshot.limits.maxCostUsd !== undefined && exceedsUsd(totals.costUsd, snapshot.limits.maxCostUsd)),
  };
}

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
  readonly maxModelCalls: number;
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

/** @experimental */
export function sharedBudgetTotals(snapshot: SharedBudgetSnapshot): SharedBudgetTotals {
  // 预留超出只在账本设有 token 或成本上限时才阻塞：没有上限时真实用量就是事实。
  const bounded = snapshot.limits.maxTotalTokens !== undefined || snapshot.limits.maxCostUsd !== undefined;
  const totals = snapshot.calls.reduce(
    (sum, call) => {
      assertCallState(call);
      return {
        modelCalls: sum.modelCalls + 1,
        totalTokens: sum.totalTokens + (call.status === "settled" ? call.totalTokens : call.reservation.totalTokens),
        costUsd: sum.costUsd + (call.status === "settled" ? call.costUsd : (call.reservation.costUsd ?? 0)),
        blocked: sum.blocked || call.status === "unknown" || (bounded && call.exceededReservation === true),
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
      totals.modelCalls > snapshot.limits.maxModelCalls ||
      (snapshot.limits.maxTotalTokens !== undefined && totals.totalTokens > snapshot.limits.maxTotalTokens) ||
      (snapshot.limits.maxCostUsd !== undefined && totals.costUsd > snapshot.limits.maxCostUsd),
  };
}

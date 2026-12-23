import { isDeepStrictEqual } from "node:util";
import {
  omitUndefined,
  priceUsage,
  resolvePriceSchedule,
  resolveUsageTotals,
  validateUsageCost,
  type Usage,
  type UsageCost,
  type UsagePricer,
} from "@sortedyuan/may/core";
import { amount, count, resourceId } from "./resource-journal.js";
import { MAX_JOURNAL_CALLS } from "./shared-budget-types.js";
import type {
  ModelReservation,
  SharedBudgetCall,
  SharedBudgetLimits,
  SharedBudgetOptions,
  SharedBudgetSnapshot,
} from "./shared-budget-types.js";

/** Delegation and direct request-ledger callers use the same upfront validation. */
export function requestCostError(
  limits: Pick<SharedBudgetLimits, "maxCostUsd"> & {
    readonly reservationCostUsd?: number;
    readonly reserveMainCostUsd?: number;
  },
): string | undefined {
  const { maxCostUsd, reservationCostUsd, reserveMainCostUsd } = limits;
  if (maxCostUsd === undefined) {
    if (reservationCostUsd !== undefined || reserveMainCostUsd !== undefined)
      return "cost reservations require maxCostUsd";
    return;
  }
  if (
    !Number.isFinite(maxCostUsd) ||
    maxCostUsd <= 0 ||
    reservationCostUsd === undefined ||
    !Number.isFinite(reservationCostUsd) ||
    reservationCostUsd <= 0 ||
    reservationCostUsd > maxCostUsd
  )
    return "maxCostUsd requires a positive reservationCostUsd within the limit";
  if (
    reserveMainCostUsd !== undefined &&
    (!Number.isFinite(reserveMainCostUsd) || reserveMainCostUsd < 0 || reserveMainCostUsd >= maxCostUsd)
  )
    return "reserveMainCostUsd must be nonnegative and below maxCostUsd";
}

export function validateLimits(limits: SharedBudgetLimits, options: SharedBudgetOptions): void {
  if (limits.maxModelCalls !== null) count(limits.maxModelCalls, "maxModelCalls");
  if (limits.maxTotalTokens !== undefined) count(limits.maxTotalTokens, "maxTotalTokens");
  if (limits.tokenPrices !== undefined && limits.pricing !== undefined)
    throw new TypeError("Configure pricing or tokenPrices independently");
  const pricing = resolvePriceSchedule(limits.pricing ?? limits.tokenPrices);
  if (options.usagePricer !== undefined && typeof options.usagePricer !== "function")
    throw new TypeError("usagePricer must be a function");
  if (limits.maxCostUsd !== undefined) {
    amount(limits.maxCostUsd, "maxCostUsd");
    if (pricing === undefined && options.usagePricer === undefined)
      throw new Error("A shared cost budget requires explicit pricing, tokenPrices, or usagePricer");
    if (pricing !== undefined && pricing.currency !== "USD")
      throw new Error("A shared cost budget requires USD pricing");
  }
}

export function validateReservation(reservation: ModelReservation, limits: SharedBudgetLimits): void {
  count(reservation.totalTokens, "reservation.totalTokens");
  if (reservation.taskId !== undefined) resourceId(reservation.taskId, "reservation.taskId");
  if (reservation.retainModelCalls !== undefined && reservation.retainModelCalls !== 0)
    count(reservation.retainModelCalls, "reservation.retainModelCalls");
  if (reservation.retainTokens !== undefined && reservation.retainTokens !== 0) {
    count(reservation.retainTokens, "reservation.retainTokens");
    if (limits.maxTotalTokens === undefined) throw new Error("retainTokens requires maxTotalTokens");
  }
  if (reservation.costUsd !== undefined) amount(reservation.costUsd, "reservation.costUsd");
  if (reservation.retainCostUsd !== undefined) {
    amount(reservation.retainCostUsd, "reservation.retainCostUsd");
    if (reservation.retainCostUsd > 0 && limits.maxCostUsd === undefined)
      throw new Error("retainCostUsd requires maxCostUsd");
  }
  if (limits.maxCostUsd !== undefined && !reservation.costUsd)
    throw new Error("A shared cost budget requires a positive per-call cost reservation");
}

export function usageTotals(
  usage: Usage | undefined,
  limits: SharedBudgetLimits,
  pricer?: UsagePricer,
  preparedCost?: UsageCost,
): { totalTokens: number; costUsd: number; cost: UsageCost } {
  const totals = resolveUsageTotals(usage);
  const totalTokens = totals.totalTokens;
  if (totalTokens === undefined || !totals.complete)
    throw new Error("Shared budget usage is unavailable; host reconciliation is required");
  const cost =
    preparedCost === undefined
      ? priceUsage(usage, limits.pricing ?? limits.tokenPrices, pricer)
      : validateUsageCost(preparedCost);
  const usd = cost.complete && cost.currency === "USD" ? cost.amount : undefined;
  if (limits.maxCostUsd !== undefined && usd === undefined)
    throw new Error("Shared cost budget usage is unavailable; complete USD accounting is required");
  const costUsd = usd ?? 0;
  amount(costUsd, "model cost");
  return { totalTokens, costUsd, cost };
}

export function estimatedTotals(reservation: ModelReservation): {
  totalTokens: number;
  costUsd: number;
  cost: UsageCost;
} {
  return {
    totalTokens: reservation.totalTokens,
    costUsd: reservation.costUsd ?? 0,
    cost: omitUndefined({
      amount: reservation.costUsd,
      currency: "USD",
      kind: "estimated",
      complete: false,
      source: "reservation",
      missingReasons: ["provider-usage-missing"],
    }),
  };
}

export function validateBudgetSnapshot(
  state: SharedBudgetSnapshot,
  id: string,
  limits: SharedBudgetLimits,
  pricer?: UsagePricer,
): void {
  if (
    !state ||
    state.format !== 1 ||
    !Number.isSafeInteger(state.revision) ||
    state.revision < 0 ||
    state.id !== id ||
    !isDeepStrictEqual(state.limits, limits) ||
    !Array.isArray(state.calls) ||
    state.calls.length > MAX_JOURNAL_CALLS ||
    (limits.maxModelCalls !== null && state.calls.length > limits.maxModelCalls)
  )
    throw new Error("Invalid shared budget journal or changed limits");
  const ids = new Set<string>();
  for (const call of state.calls) {
    resourceId(call.id, "model call id");
    validateReservation(call.reservation, limits);
    if (ids.has(call.id) || !["pending", "settled", "unknown"].includes(call.status))
      throw new Error("Invalid shared budget call");
    if (call.estimated !== undefined && (typeof call.estimated !== "boolean" || call.status !== "settled")) {
      throw new Error("Invalid shared budget estimate");
    }
    ids.add(call.id);
    if (call.status === "settled") {
      const actual =
        call.estimated === true
          ? estimatedTotals(call.reservation)
          : pricer === undefined
            ? usageTotals(call.usage, limits)
            : storedUsageTotals(call, limits);
      if (call.totalTokens !== actual.totalTokens || call.costUsd !== actual.costUsd)
        throw new Error("Inconsistent shared budget usage");
      if (call.cost !== undefined && !isDeepStrictEqual(call.cost, actual.cost))
        throw new Error("Inconsistent shared budget pricing result");
    }
  }
}

function storedUsageTotals(
  call: SharedBudgetCall,
  limits: SharedBudgetLimits,
): { totalTokens: number; costUsd: number; cost: UsageCost } {
  const totals = resolveUsageTotals(call.usage);
  if (!totals.complete || totals.totalTokens === undefined || call.cost === undefined)
    throw new Error("Shared budget custom pricing receipt is unavailable");
  const cost = validateUsageCost(call.cost);
  const usd = cost.complete && cost.currency === "USD" ? cost.amount : undefined;
  if (limits.maxCostUsd !== undefined && usd === undefined)
    throw new Error("Shared cost budget requires complete USD accounting");
  return { totalTokens: totals.totalTokens, costUsd: usd ?? 0, cost };
}

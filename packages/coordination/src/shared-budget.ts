import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import {
  deepFreeze,
  MayError,
  resolvePriceSchedule,
  type TokenPriceSchedule,
  type UsageCost,
  type UsagePricer,
} from "@sortedyuan/may/core";
import type { Model, Usage } from "@sortedyuan/may/core";
import { ResourceJournal, resourceId } from "./resource-journal.js";
import { wrapBudgetModel } from "./shared-budget-model.js";
import {
  exceedsUsd,
  MAX_JOURNAL_CALLS,
  sharedBudgetTotals,
  type ExternalCallResult,
  type ModelReservation,
  type SharedBudgetLimits,
  type SharedBudgetOptions,
  type SharedBudgetSnapshot,
  type SharedBudgetTotals,
} from "./shared-budget-types.js";
import {
  estimatedTotals,
  usageTotals,
  validateBudgetSnapshot,
  validateLimits,
  validateReservation,
} from "./shared-budget-validation.js";

export {
  sharedBudgetTotals,
  type ExternalCallResult,
  type ModelReservation,
  type SharedBudgetCall,
  type SharedBudgetLimits,
  type SharedBudgetOptions,
  type SharedBudgetSnapshot,
  type SharedBudgetTotals,
} from "./shared-budget-types.js";

/** Team-wide, single-host model-call accounting, independent of individual Run budgets.
 * @experimental
 */
export class FileSharedBudget {
  private readonly active = new Set<string>();
  private failed = false;
  private constructor(
    private readonly journal: ResourceJournal<SharedBudgetSnapshot>,
    readonly limits: SharedBudgetLimits,
    private readonly usagePricer?: UsagePricer,
  ) {}

  /** Monitoring only: pending calls remain pending, no lock stealing or reconciliation. */
  static inspect(
    directory: string,
    id: string,
    limits: SharedBudgetLimits,
    options: SharedBudgetOptions = {},
  ): Promise<SharedBudgetSnapshot | undefined> {
    resourceId(id, "shared budget id");
    validateLimits(limits, options);
    return ResourceJournal.inspect(
      join(resolve(directory), `${createHash("sha256").update(id).digest("hex")}.budget.jsonl`),
      (state: SharedBudgetSnapshot) => validateBudgetSnapshot(state, id, limits, options.usagePricer),
    );
  }

  static async open(
    directory: string,
    id: string,
    limits: SharedBudgetLimits,
    options: SharedBudgetOptions = {},
  ): Promise<FileSharedBudget> {
    resourceId(id, "shared budget id");
    validateLimits(limits, options);
    const frozen = Object.freeze({
      ...limits,
      ...(limits.tokenPrices ? { tokenPrices: deepFreeze(structuredClone(limits.tokenPrices)) } : {}),
      ...(limits.pricing === undefined ? {} : { pricing: resolvePriceSchedule(limits.pricing) as TokenPriceSchedule }),
    });
    const initial: SharedBudgetSnapshot = { format: 1, revision: 0, id, limits: frozen, calls: [] };
    const journal = await ResourceJournal.open(
      join(resolve(directory), `${createHash("sha256").update(id).digest("hex")}.budget.jsonl`),
      initial,
      (state) => validateBudgetSnapshot(state, id, frozen, options.usagePricer),
    );
    try {
      const snapshot = await journal.snapshot();
      // A reservation surviving process ownership has unknown provider effects, even if no result was saved.
      if (snapshot.calls.some((call) => call.status === "pending")) {
        await journal.transact((state) => ({
          ...state,
          calls: state.calls.map((call) =>
            call.status === "pending" ? { ...call, status: "unknown" as const } : call,
          ),
        }));
      }
      return new FileSharedBudget(journal, frozen, options.usagePricer);
    } catch (error) {
      await journal.close();
      throw error;
    }
  }

  snapshot(): Promise<SharedBudgetSnapshot> {
    return this.journal.snapshot();
  }

  async totals(): Promise<SharedBudgetTotals> {
    return sharedBudgetTotals(await this.snapshot());
  }

  /** Place at the physical request boundary, inside retry wrappers; hidden retries are not accounted. */
  wrapModel(model: Model, options: { readonly reservation: ModelReservation }): Model {
    const reservation = Object.freeze({ ...options.reservation });
    validateReservation(reservation, this.limits);
    return wrapBudgetModel(model, reservation, {
      limits: this.limits,
      usagePricer: this.usagePricer,
      begin: (id) => this.beginCall(id),
      end: (id) => {
        this.active.delete(id);
      },
      reserve: (id, requested) => this.reserve(id, requested),
      settle: (id, usage, estimated, cost) => this.settle(id, usage, estimated, cost),
      markUnknown: (id) => this.markUnknown(id),
      markFailed: () => {
        this.failed = true;
      },
    });
  }

  /**
   * 在发起调用前原子预留额度。额度不足或账本已阻塞时立即抛错，不发出任何请求。
   */
  async reserveCall(id: string, reservation: ModelReservation): Promise<void> {
    await this.reserve(id, reservation);
  }

  /**
   * 调用完成后按真实 usage 计账。usage 不可用时该调用记为 unknown，账本随即阻塞，
   * 下一个调用会在发出前失败。
   */
  async settleCall(id: string, usage: Usage | undefined, preparedCost?: UsageCost): Promise<void> {
    if (usage === undefined) {
      await this.markUnknown(id);
      return;
    }
    await this.settle(id, usage, false, preparedCost);
  }

  /** 调用失败或被中断：该调用记为 unknown，需要宿主核对外部影响。 */
  async markCallUnknown(id: string): Promise<void> {
    await this.markUnknown(id);
  }

  /**
   * 为不由 Model 接口发起的调用预留额度并计账，例如 provider 原生上下文压缩。
   *
   * 结果带 provider 上报的 usage 时按真实用量结账；没有 usage 时按预留值保守计账，
   * 并在账本中标记为估计值。调用失败时该调用记为 unknown。
   *
   * 预留等待与调用过程都计入在途调用，因此账本不会在它结束之前关闭。
   */
  async runExternal<T extends ExternalCallResult>(
    id: string,
    reservation: ModelReservation,
    operation: () => Promise<T>,
  ): Promise<T> {
    resourceId(id, "model call id");
    this.beginCall(id);
    try {
      await this.reserve(id, reservation);
      let settled = false;
      try {
        const result = await operation();
        const reported = result.usage;
        await this.settle(id, reported ?? { totalTokens: reservation.totalTokens }, reported === undefined);
        settled = true;
        return result;
      } finally {
        if (!settled) await this.markCallUnknown(id);
      }
    } finally {
      this.active.delete(id);
    }
  }

  /** Host-only verified accounting. Never retries a provider request or releases a tool result. */
  async reconcile(callId: string, usage: Usage, evidence: string): Promise<void> {
    resourceId(callId, "model call id");
    resourceId(evidence, "reconciliation evidence");
    if (this.active.has(callId)) throw new Error("Cannot reconcile an active model call");
    const actual = usageTotals(usage, this.limits, this.usagePricer);
    await this.journal.transact((state) => {
      const call = state.calls.find((candidate) => candidate.id === callId);
      if (!call || (call.status !== "unknown" && !call.exceededReservation && !call.estimated))
        throw new Error("Only unknown usage or an exceeded reservation can be reconciled");
      return {
        ...state,
        calls: state.calls.map((candidate) =>
          candidate.id === callId
            ? {
                ...candidate,
                status: "settled" as const,
                usage: { ...usage },
                ...actual,
                estimated: false,
                exceededReservation: false,
                reconciliation: evidence,
              }
            : candidate,
        ),
      };
    });
  }

  close(): Promise<void> {
    if (this.active.size > 0)
      return Promise.reject(new Error("Cannot close a shared budget while model or external calls are active"));
    return this.journal.close();
  }

  private beginCall(id: string): void {
    if (this.active.has(id)) throw new Error("Model call already active");
    this.active.add(id);
  }

  private async reserve(id: string, reservation: ModelReservation): Promise<void> {
    if (this.failed) throw new Error("Shared budget write outcome unknown; reopen before continuing");
    resourceId(id, "model call id");
    reservation = Object.freeze({ ...reservation });
    validateReservation(reservation, this.limits);
    await this.journal.transact((state) => {
      if (state.calls.some((call) => call.id === id))
        throw new Error("Model call already reserved; inspect/reconcile instead of replaying it");
      const totals = sharedBudgetTotals(state);
      if (totals.blocked) throw new Error(budgetBlockedMessage(state, totals));
      if (state.calls.length + (reservation.retainModelCalls ?? 0) >= MAX_JOURNAL_CALLS)
        throw new MayError("SHARED_BUDGET_STORAGE_FULL", "Shared budget journal reached its local storage limit");
      // The comparison and the append must use the same journal revision, including concurrent reservations.
      if (
        state.limits.maxModelCalls !== null &&
        reservation.retainModelCalls &&
        totals.modelCalls + 1 > state.limits.maxModelCalls - reservation.retainModelCalls
      )
        throw new MayError(
          "DELIVERY_RESERVE_CALLS",
          "Shared budget capacity reserved for final delivery (model calls)",
        );
      if (
        reservation.retainTokens &&
        state.limits.maxTotalTokens !== undefined &&
        totals.totalTokens + reservation.totalTokens > state.limits.maxTotalTokens - reservation.retainTokens
      )
        throw new MayError("DELIVERY_RESERVE_TOKENS", "Shared budget capacity reserved for final delivery (tokens)");
      if (
        reservation.retainCostUsd &&
        state.limits.maxCostUsd !== undefined &&
        exceedsUsd(totals.costUsd + (reservation.costUsd ?? 0) + reservation.retainCostUsd, state.limits.maxCostUsd)
      )
        throw new MayError("DELIVERY_RESERVE_COST", "Shared budget capacity reserved for final delivery (USD)");
      if (
        (state.limits.maxModelCalls !== null && totals.modelCalls + 1 > state.limits.maxModelCalls) ||
        (state.limits.maxTotalTokens !== undefined &&
          totals.totalTokens + reservation.totalTokens > state.limits.maxTotalTokens) ||
        (state.limits.maxCostUsd !== undefined &&
          reservation.costUsd !== undefined &&
          exceedsUsd(totals.costUsd + reservation.costUsd, state.limits.maxCostUsd))
      )
        throw new MayError("SHARED_BUDGET_EXHAUSTED", "Shared budget has insufficient unreserved capacity");
      return { ...state, calls: [...state.calls, { id, status: "pending", reservation }] };
    });
  }

  private async settle(
    id: string,
    usage?: Usage,
    estimated = false,
    preparedCost?: UsageCost,
  ): Promise<SharedBudgetSnapshot> {
    let refused: { cause: unknown } | undefined;
    const snapshot = await this.journal.transact((state) => ({
      ...state,
      calls: state.calls.map((call) => {
        if (call.id !== id) return call;
        let actual: ReturnType<typeof usageTotals>;
        try {
          actual = estimated
            ? estimatedTotals(call.reservation)
            : usageTotals(usage, this.limits, this.usagePricer, preparedCost);
        } catch (error) {
          if (this.limits.maxCostUsd === undefined || call.status !== "pending") throw error;
          // Persist the failed receipt before accepting another reservation, including
          // when a caller manages reserveCall/settleCall directly.
          refused = { cause: error };
          return { id, status: "unknown" as const, reservation: call.reservation };
        }
        return {
          id: call.id,
          status: "settled" as const,
          reservation: call.reservation,
          usage: { ...usage },
          ...actual,
          ...(estimated ? { estimated: true } : {}),
          exceededReservation:
            actual.totalTokens > call.reservation.totalTokens ||
            (call.reservation.costUsd !== undefined && exceedsUsd(actual.costUsd, call.reservation.costUsd)),
        };
      }),
    }));
    if (refused) throw refused.cause;
    return snapshot;
  }

  private async markUnknown(id: string): Promise<void> {
    await this.journal.transact((state) => ({
      ...state,
      calls: state.calls.map((call) =>
        call.id === id ? { id: call.id, status: "unknown" as const, reservation: call.reservation } : call,
      ),
    }));
  }
}

function budgetBlockedMessage(state: SharedBudgetSnapshot, totals: SharedBudgetTotals): string {
  if (state.calls.some((call) => call.status === "unknown")) {
    return "Shared budget has unknown model usage; reconcile it before continuing";
  }
  if (state.limits.maxModelCalls !== null && totals.modelCalls > state.limits.maxModelCalls) {
    return `Shared budget model call limit reached (${totals.modelCalls}/${state.limits.maxModelCalls})`;
  }
  if (state.limits.maxTotalTokens !== undefined && totals.totalTokens > state.limits.maxTotalTokens) {
    return `Shared budget token limit reached (${totals.totalTokens}/${state.limits.maxTotalTokens} tokens)`;
  }
  if (state.limits.maxCostUsd !== undefined) {
    if (state.calls.some((call) => call.estimated))
      return "Shared budget has an unknown cost; reconcile it before continuing";
    if (exceedsUsd(totals.costUsd, state.limits.maxCostUsd))
      return `Shared budget cost limit reached (${totals.costUsd}/${state.limits.maxCostUsd} USD)`;
  }
  return "Shared budget reservation limit reached; reconcile the overrun before continuing";
}

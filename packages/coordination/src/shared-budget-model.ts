import {
  ModelResponseValidationError,
  omitUndefined,
  priceUsage,
  type Model,
  type ModelEvent,
  type Usage,
  type UsageCost,
  type UsagePricer,
} from "@sortedyuan/may/core";
import {
  sharedBudgetTotals,
  type ModelReservation,
  type SharedBudgetLimits,
  type SharedBudgetSnapshot,
} from "./shared-budget-types.js";

interface BudgetModelAccounting {
  readonly limits: SharedBudgetLimits;
  readonly usagePricer: UsagePricer | undefined;
  begin(id: string): void;
  end(id: string): void;
  reserve(id: string, reservation: ModelReservation): Promise<void>;
  settle(id: string, usage?: Usage, estimated?: boolean, cost?: UsageCost): Promise<SharedBudgetSnapshot>;
  markUnknown(id: string): Promise<void>;
  markFailed(): void;
}

export function wrapBudgetModel(model: Model, reservation: ModelReservation, budget: BudgetModelAccounting): Model {
  return {
    get limits() {
      return model.limits;
    },
    get reportsAttempts() {
      return model.reportsAttempts;
    },
    get supportsRequestRecording() {
      return model.supportsRequestRecording === true;
    },
    get capabilityVersion() {
      return model.capabilityVersion;
    },
    get configuration() {
      return model.configuration;
    },
    ...omitUndefined({ preflight: model.preflight?.bind(model) }),
    async *stream(request, streamOptions): AsyncIterable<ModelEvent> {
      streamOptions.signal.throwIfAborted();
      const id = streamOptions.modelCallId;
      if (id === undefined) throw new Error("Shared budget requires a stable modelCallId");
      budget.begin(id);
      let settled = false;
      let reserved = false;
      let validationError: ModelResponseValidationError | undefined;
      try {
        await budget.reserve(id, reservation);
        reserved = true;
        streamOptions.signal.throwIfAborted();
        for await (const event of model.stream(request, streamOptions)) {
          if (event.type === "response.completed") {
            if (settled) {
              settled = false;
              throw new Error("Model emitted multiple completion events");
            }
            const snapshot = await budget.settle(id, event.usage);
            settled = true;
            if (sharedBudgetTotals(snapshot).blocked)
              throw new Error("Shared budget exceeded; model result was not released to tools");
            const cost = snapshot.calls.find((call) => call.id === id)?.cost;
            if (
              cost !== undefined &&
              (budget.limits.pricing !== undefined ||
                budget.limits.tokenPrices !== undefined ||
                budget.usagePricer !== undefined ||
                event.usage?.reportedCost !== undefined)
            ) {
              yield { ...event, cost };
              continue;
            }
          }
          yield event;
        }
        if (!settled) throw new Error("Model stream ended without accounted usage");
      } catch (error) {
        if (error instanceof ModelResponseValidationError) {
          validationError = error;
          if (reserved && !settled && error.usage !== undefined) {
            let cost = error.cost;
            const priced =
              budget.limits.pricing !== undefined ||
              budget.limits.tokenPrices !== undefined ||
              budget.usagePricer !== undefined ||
              error.usage.reportedCost !== undefined;
            try {
              const preparedCost = priced
                ? (cost ??
                  priceUsage(error.usage, budget.limits.pricing ?? budget.limits.tokenPrices, budget.usagePricer))
                : undefined;
              cost = preparedCost ?? cost;
              const snapshot = await budget.settle(id, error.usage, false, preparedCost);
              settled = true;
              if (priced) cost = snapshot.calls.find((call) => call.id === id)?.cost;
              validationError = new ModelResponseValidationError(
                error.message,
                omitUndefined({ cause: error, usage: error.usage, cost }),
              );
              if (sharedBudgetTotals(snapshot).blocked)
                throw new Error("Shared budget exceeded after an invalid model response");
            } catch (accountingError) {
              validationError = validationAccountingError(error, accountingError, cost);
            }
            throw validationError;
          }
        }
        throw error;
      } finally {
        try {
          if (reserved && !settled) {
            try {
              await budget.markUnknown(id);
            } catch (error) {
              budget.markFailed();
              throw validationError === undefined
                ? error
                : validationAccountingError(validationError, error, validationError.cost);
            }
          }
        } finally {
          budget.end(id);
        }
      }
    },
  };
}

function validationAccountingError(
  error: ModelResponseValidationError,
  accountingError: unknown,
  cost?: UsageCost,
): ModelResponseValidationError {
  return new ModelResponseValidationError(
    error.message,
    omitUndefined({
      cause: new AggregateError([error, accountingError], "Model response validation and budget accounting failed"),
      usage: error.usage,
      cost,
    }),
  );
}

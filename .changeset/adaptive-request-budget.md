---
"@sortedyuan/coordination": minor
---

Use `maxModelCalls: null` to disable the shared call-count limit while retaining
usage accounting and the local journal's storage limits. Reserve USD for final
delivery and inspect capacity after outstanding holds. Opt in to adaptive
delegation for per-task admission decisions and feedback about duplicate work
and overlapping file ownership.

**Breaking change**. Consumers reading `SharedBudgetLimits.maxModelCalls` and
`DelegationState.budget.maxModelCalls` must handle `null` before arithmetic.
With `maxCostUsd`, supply a positive `costUsd` per call. Reconcile external
operations missing provider usage before issuing another call on that ledger.
`withRequestBudget()` preserves the model's original cost on validation errors
and completed events. Read shared estimates from the request ledger and set
Run prices separately when enforcing an independent Run cost limit.

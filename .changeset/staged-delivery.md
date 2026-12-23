---
"@sortedyuan/may": minor
"@sortedyuan/coordination": minor
"@sortedyuan/maybecode": minor
---

Set `maxSteps: null` to remove the host step ceiling while keeping explicit Run limits. Existing defaults are unchanged. Consumers of the experimental budget progress hook should handle an absent `remaining.steps` when no ceiling applies.

Configure child soft budgets and wait policies in MaybeCode. A child can submit a partial result, continue in the same Session after verification, and return its evidence before its hard limit. The main Agent can inspect spendable capacity, compare approaches and stop redundant work. A staged child cancelled by its parent lets an outstanding model call settle without starting new tools. Budget stops retain a `limitedBy` reason in durable outcome inspection. The final main model request with budget awareness enabled accepts only a text answer.

Workers can exchange authorized sibling messages at the delegation depth limit. Waiting for a message releases the execution slot and reserves capacity for one model call on wakeup. Parents using staged delivery can still send instructions to their own children when sibling messaging is disabled.

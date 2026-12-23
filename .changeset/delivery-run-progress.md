---
"@sortedyuan/may": minor
"@sortedyuan/coding-tools": minor
"@sortedyuan/maybecode": minor
---

Expose remaining Run limits to model hooks. MaybeCode supports a configurable main step ceiling in ACP and settings. It shortens repeated large tool outputs and reserves the delivery window after the first step by rejecting new delegations and background shell starts. Set `apps.maybecode.budgetAwareness` to `false` to disable these changes to model requests and tool availability. Set `apps.maybecode.delivery` to `false` to disable incremental delivery instructions and in-memory snapshots of workspace text files.

---
"@sortedyuan/coordination": minor
"@sortedyuan/maybecode": minor
---

Let the main Agent reserve time, model calls and tokens for finishing its work.
With a time reserve, child shell commands now leave time for cleanup before the Run deadline.
Inspect shared capacity, task usage and partial findings during delegation.
Optionally run and cancel background children. Interrupted operations with
uncertain effects now identify the tasks requiring verification before recovery.
Child Runs now identify delivery reserves for time, calls and tokens with separate error codes.
Check each delegation batch against the shared budget before creating children.
Protect first calls and parent continuations from concurrent spending. When a
batch cannot fit, the parent receives a tool error and can finish directly.

---
"@sortedyuan/coding-tools": patch
---

Handle macOS `EPERM` from negative-PGID `SIGKILL` during host process-group termination by probing live group members via `/bin/ps` and signaling surviving processes before waiting for exit.

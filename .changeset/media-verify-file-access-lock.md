---
"@sortedyuan/media": patch
---

Coordinate `FileMediaStore.save` and `FileMediaStore.verify` on the same canonicalized store path and move target `realpath` resolution inside the shared `withFileAccess` lock so concurrent image verification and atomic replacement no longer race into Windows `EPERM` rename failures.

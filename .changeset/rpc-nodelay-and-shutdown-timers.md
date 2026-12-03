---
"@sortedyuan/gateway": patch
"@sortedyuan/eval": patch
"@sortedyuan/lsp-tools": patch
"@sortedyuan/coding-tools": patch
---

Enable `TCP_NODELAY` on Gateway TCP RPC client sockets to avoid Linux Nagle/Delayed-ACK round-trip stalls and destroy stdio child streams on close; keep bounded termination and shutdown timeout timers referenced while awaited so Node 22 event loops do not exit before timeout settlement.

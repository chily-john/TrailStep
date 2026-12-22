---
"@trailstep/mcp": patch
---

Keep a detached `trst_run_workflow` CLI alive after the tool returns: the wrapper now redirects the child's stderr to a private temporary file instead of a pipe it closes on hand-off, so later provider stderr writes (for example warnings after `agent.promptSent`) cannot hit `EPIPE` and abort the background run. Early-exit stderr diagnostics are still read from that file (bounded to about 1 MiB), and the file is removed on a best-effort basis.

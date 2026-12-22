---
"@trailstep/core": patch
"@trailstep/mcp": patch
"@trailstep/provider-pi": patch
---

Dashboard, MCP, and Pi-provider sweep hardening:

- Dashboard event reducer preserves the durable trail append order instead of re-sorting same-millisecond events by timestamp and random UUID, and the SSE stream route confines run directories through core's realpath run-identifier validation so a symlink inside the runs root cannot escape it. Core's new `resolveContainedRunArtifactPath` also confines realpaths of run artifacts (`events.jsonl`) to the canonical run directory, shared by core's event-log reads/writes, the dashboard SSE route, and MCP watch, so a symlinked `events.jsonl` inside a legitimate run directory is rejected.
- Provider-pi's session reader no longer treats a header-only session as budget-exceeded when `maxEntries` is 1; a file with a following record still stops at the entry limit.

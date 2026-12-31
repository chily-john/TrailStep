---
"@trailstep/cli": minor
"@trailstep/mcp": minor
---

Add a fleet overview command and MCP tool for supervising multiple long-running runs.

- `trailstep ps` projects existing core run summaries into an attention-first fleet snapshot: `waiting`, `stale`, and `unknown` runs come first, then `active` runs, with workflow, current branch/step, pending waits, branch/cell detail, and last activity. It hides terminal history by default, adds it with `--all`, redraws in place with `--watch` / `--interval-ms`, and emits one machine snapshot with `--json`.
- `trst_list_runs` is the MCP thin wrapper over `trailstep ps --json`, exposing the non-blocking fleet view to agents without adding another runtime state source. Pass `all: true` to include terminal and archived runs.
- The MCP surface grows from six to seven static tools; all existing tools and CLI contracts are unchanged.

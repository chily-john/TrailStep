---
"@trailstep/core": patch
"@trailstep/cli": patch
"@trailstep/mcp": patch
---

Make `trailstep watch --verbosity normal` usable for the default watch loop: repeated message text (for example the same delegate task shown under more than one step) is deduplicated while keeping the transition entry, per-message digest text is capped at 200 characters, and a terminal `workflow.completed` message is omitted from the digest when `output` already carries the result. Crash diagnostics now include `ownerPid` and `ownerAlive` when a readable `run.lock` exists, in both the machine JSON snapshot and human stop output. `brief` remains the default and recommended verbosity; CLI/MCP docs and tool guidance say so.

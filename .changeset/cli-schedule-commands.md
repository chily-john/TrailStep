---
"@trailstep/cli": minor
---

Add bounded project-scoped scheduling commands: `trailstep schedule list|add|remove|due`. Schedules live in `.mountain/schedules.json` (schemaVersion 1) with a stable id, CLI-resolvable workflow ref, bounded input object, simple interval duration (no cron expressions), and optional `enabled`. `list` validates the schema and reports last-run/due status, `add`/`remove` update the file atomically with fail-closed workflow ref and input validation, and `due` starts due runs in the background through the existing CLI run path with `--dry-run`/`--now`/`--json`, durable `.mountain/schedules-state.json` state and `.mountain/schedules-state.lock` overlap protection, active-run skipping, and a bounded max of 4 starts per invocation. No daemon, remote scheduler, core runtime/schema change, or MCP change is added; external cron/CI invokes `trailstep schedule due --json`.

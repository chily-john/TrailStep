---
"@trailstep/cli": patch
---

`trailstep init` and pi MCP registration now reconcile a stale TrailStep-managed pi `mcp.json` entry in place when it uses a recognized TrailStep CLI layout (`.../@trailstep/cli/dist/index.js` or monorepo `.../engine/cli/dist/index.js`) or a bare `trailstep` shim (with no `TRAILSTEP_CLI_ENTRY` or one pointing at a recognized layout), or has outdated exposure/description/toolExposure. The write reports `updated` whenever the merged entry content changes (including command or env changes), skips rewriting semantically equal entries (ignoring formatting/key order), preserves non-managed pi fields and extra env vars, updates or removes the managed `TRAILSTEP_CLI_ENTRY`, and refuses genuinely foreign differently-configured entries or entries with malformed `env` under the same server name without modifying the file.

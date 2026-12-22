---
"@trailstep/cli": patch
---

`trailstep init` and pi MCP registration now reconcile a stale TrailStep-managed pi `mcp.json` entry in place (old CLI entry path, bare `trailstep` shim, outdated exposure/description/toolExposure) while preserving non-managed pi fields and extra env vars, updating or removing the managed `TRAILSTEP_CLI_ENTRY`, and still refusing genuinely foreign differently-configured entries under the same server name.
